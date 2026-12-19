import * as dgram from "dgram";
import { accessSync, constants } from "fs";
import { spawn, ChildProcess } from "child_process";
import { performance } from "perf_hooks";
import { createInterface } from "readline";
import { LightingDJState, buildDJAnnouncement } from "./lighting-djlink";
import { DeckReadout, LightingNetwork, MusicConnectors } from "./lighting-controller";
import { privateIPv4 } from "./lighting-protocol";
import { DjayReader, DjayOnAir, djayRunning } from "./djay-reader";
import { LightingSeratoReader } from "./lighting-serato";
import { A9Controls, A9Input } from "./a9-controls";
import { A9NetworkEQ } from "./a9-network";
export type { A9Controls } from "./a9-controls";

interface Options {
  onA9?: (state: A9Controls) => void;
  helperPath: string;
  onTempo: (bpm: number) => void;
  onTrack: (source: "cdj" | "serato" | "djay", description: string, key: string) => void;
  onStatus: (s: { bpm?: number | null; tempoSource?: string | null; a9Fresh?: boolean; a9USB?: boolean; a9NetworkEQ?: boolean; deckReadout?: DeckReadout[]; error?: string | null }) => void;
  djaySelected?: () => boolean;
  legacySerato?: () => Promise<{ title: string; artist: string } | null> | { title: string; artist: string } | null;
}
export class LightingConnectors implements MusicConnectors {
  private sockets: dgram.Socket[] = [];
  private child: ChildProcess | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  private retries = new Set<ReturnType<typeof setTimeout>>();
  private epoch = 0;
  private running = false;
  private currentNative: () => string | null = () => null;
  private djayKey: string | null = null;
  private seratoRunning = false;
  private serato: LightingSeratoReader | null = null;
  private readonly controls: A9Input;
  constructor(private options: Options) { this.controls = new A9Input(options.onA9); }
  private async bind(port: number): Promise<dgram.Socket> {
    const socket = dgram.createSocket("udp4");
    await new Promise<void>((resolve, reject) => {
      socket.once("error", reject); socket.bind(port, () => { socket.removeListener("error", reject); resolve(); });
    }).catch((e) => { try { socket.close(); } catch {} throw e; });
    socket.on("error", (e) => this.options.onStatus({ error: `DJ network: ${e.message}` }));
    this.sockets.push(socket); return socket;
  }
  async start(network: LightingNetwork): Promise<void> {
    await this.stop(); const epoch = ++this.epoch; this.running = true;
    const current = () => this.running && epoch === this.epoch;
    const state = new LightingDJState();
    const djay = new DjayReader();
    let djayAir = new DjayOnAir();
    let djayActive = false;
    djay.read();
    this.currentNative = () => {
      const now = performance.now();
      const deck = state.snapshot(now).decks.filter(d => now - d.updatedAt < 3000 && d.playing && d.onAir && d.identity).sort((a,b) => Number(b.master)-Number(a.master))[0];
      return deck ? `cdj:${deck.player}:${deck.identity}` : null;
    };
    const occupied = new Map<number, number>(); let observer: number | null = null;
    let usbTempo: { bpm: number; at: number } | null = null;
    const networkEQ = new A9NetworkEQ(network, this.controls);
    let lastUSB = -Infinity;
    const clearUSB = () => {
      lastUSB = -Infinity;
      usbTempo = null;
      networkEQ.clear();
      this.controls.reset();
    };
    // The helper reports its USB subscription every second, even with
    // stationary knobs. Losing that input must never stop the CDJ sockets.
    const usbReady = (now: number) => now - lastUSB < 3000;
    let capture = false, helperError: string | null = null;
    const mixerPacket = (payload: Buffer, ip: string, now: number) => {
      // No buffered Ethernet data while USB owns the controls. A handoff
      // must be followed by a new pair of network frames.
      if (lastUSB === -Infinity && this.options.onA9) networkEQ.receive(payload, ip, now, state.snapshot(now));
    };
    const beatPacket = (payload: Buffer, ip: string) => {
      const now = performance.now();
      if (payload[10] === 0x39) return mixerPacket(payload, ip, now);
      if (state.updateChannels(payload, now) && this.options.onA9) {
        networkEQ.onAir(ip, now, payload);
        networkEQ.fresh(now);
        this.controls.refresh(state.snapshot(now));
      }
      state.updateBeat(payload, now);
    };
    try {
      try { accessSync(this.options.helperPath, constants.X_OK); }
      catch { throw new Error("Bundled A9 receiver is missing. Reinstall DJ Bridge."); }
      const announce = await this.bind(50000); if (!current()) { await this.stop(); return; }
      const updates = await this.bind(50002); if (!current()) { await this.stop(); return; }
      updates.setBroadcast(true);
      announce.on("message", (p, info) => {
        if (!current() || info.address === network.address || !privateIPv4(info.address)) return;
        if (p.length >= 54 && p.subarray(0, 10).toString() === "Qspt1WmJOL" && p[10] === 6) {
          occupied.set(p[36], performance.now()); if (observer === p[36]) observer = null;
        }
      });
      updates.on("message", (p, info) => {
        if (!current() || !privateIPv4(info.address) || info.address === network.address) return;
        if (p[10] === 0x39) return mixerPacket(p, info.address, performance.now());
        const deck = state.updateDeck(p, performance.now());
        if (deck) this.options.onTrack("cdj", `CDJ ${deck.player} → A9 channel ${deck.mixerChannel}`, `cdj:${deck.player}:${deck.identity}`);
      });
      try {
        const beats = await this.bind(50001);
        beats.on("message", (p, info) => { if (current() && privateIPv4(info.address)) beatPacket(p, info.address); });
      } catch (e: any) { if (e.code !== "EADDRINUSE") throw e; capture = true; }
      if (!current()) { await this.stop(); return; }
      const launch = () => {
        if (!current()) return;
        helperError = null;
        const child = spawn(this.options.helperPath, capture ? ["--capture", network.name] : [], { stdio: ["ignore", "pipe", "pipe"] });
        this.child = child;
        const lines = createInterface({ input: child.stdout! });
        lines.on("line", (line) => {
          if (!current() || line.length > 4096) return;
          try {
            const event = JSON.parse(line);
            const now = performance.now();
            if (event.type === "usb") {
              const available = event.connected === true && event.sources === 1;
              // Repeated "no USB" health reports must not erase a valid LAN stream.
              if (available ? event.changed === true || !usbReady(now) : lastUSB !== -Infinity) clearUSB();
              if (available) lastUSB = now;
            }
            if (event.type === "a9" && usbReady(now) && this.options.onA9) this.controls.receive(event.messages, state.snapshot(now));
            if (event.type === "serato") this.seratoRunning = event.running === true;
            if (event.type === "tempo" && usbReady(now) && Number.isFinite(event.bpm) && event.bpm >= 30 && event.bpm <= 300) usbTempo = { bpm: event.bpm, at: now };
            if (event.type === "packet" && typeof event.payload === "string" && privateIPv4(event.source)) beatPacket(Buffer.from(event.payload, "base64"), event.source);
            if (event.type === "error" && typeof event.message === "string") {
              helperError = capture && event.message.startsWith("DJ beat port is busy and packet capture is unavailable")
                ? "UDP 50001 is busy and capture is unavailable. CDJ beats and A9 on-air data are blocked. When safe, free the port by turning off AnyDesk local discovery or closing the app using it. Then switch Music connectors off and back on."
                : event.message.slice(0, 300);
              this.options.onStatus({ error: helperError });
            }
          } catch { /* ignore malformed helper output */ }
        });
        child.stderr?.on("data", () => {});
        child.on("error", () => { if (current()) { helperError = "Bundled A9 receiver could not start. Reinstall DJ Bridge."; this.options.onStatus({ error: helperError }); } });
        child.on("close", () => {
          lines.close(); if (this.child === child) this.child = null;
          if (!current()) return;
          clearUSB(); this.options.onStatus({ a9USB: false, a9NetworkEQ: false, deckReadout: undefined, error: "A9 receiver reconnecting" });
          const retry = setTimeout(() => { this.retries.delete(retry); launch(); }, 3000); retry.unref(); this.retries.add(retry);
        });
      };
      launch();
      this.serato = new LightingSeratoReader((key) => { if (current()) this.options.onTrack("serato", "Serato played-track history", key); }, this.options.legacySerato);
      const started = performance.now();
      const presence = setInterval(() => {
        if (!current() || performance.now() - started < 8000) return;
        if (observer === null) observer = Array.from({ length: 9 }, (_, i) => i + 7).find((n) => performance.now() - (occupied.get(n) ?? -Infinity) > 10000) ?? null;
        if (observer !== null) updates.send(buildDJAnnouncement(network.address, network.mac, observer), 50000, network.broadcast);
      }, 1500);
      const music = setInterval(() => {
        if (!current()) return;
        const now = performance.now(), snapshot = state.snapshot(now);
        if (lastUSB !== -Infinity && !usbReady(now)) clearUSB();
        const a9NetworkEQ = networkEQ.fresh(now);
        // Visual output can be armed after the knobs have been moved.
        // Republish the current state locally. Sender deduplicates frames.
        this.controls.refresh(snapshot, true);
        const usb = usbTempo !== null && now - usbTempo.at < 3000;
        const bpm = usb ? usbTempo!.bpm : state.tempo(now);
        const source = bpm === null ? null : usb ? "A9 USB" : "Native CDJ";
        // Show the three signals independently. Playback and tempo can be
        // valid while a deck reports no usable track ID or the A9 is stale.
        const deckReadout = ([2, 3] as const).map(channel => {
          const player = channel - 1;
          const deck = snapshot.decks.find(d => d.player === player && d.mixerChannel === channel && now - d.updatedAt < 3000);
          return { channel, player, fader: usbReady(now) ? this.controls.fader(channel) : null,
            onAir: snapshot.a9Fresh ? snapshot.channels.includes(channel) : null,
            playing: deck?.playing ?? null, identified: Boolean(deck?.identity) };
        });
        this.options.onStatus({ bpm, tempoSource: source, a9Fresh: snapshot.a9Fresh, a9USB: usbReady(now), a9NetworkEQ, deckReadout,
          error: helperError ?? (bpm !== null && bpm > 225 ? "Tempo exceeds MA's 225 BPM limit" : null) });
        if (bpm !== null) this.options.onTempo(bpm);
      }, 500);
      const history = setInterval(() => {
        if (!current()) return;
        void this.serato?.poll().catch(() => {});
        const active = Boolean(this.options.djaySelected?.()) && djayRunning();
        if (!active) {
          if (djayActive) { djay.reset(); djay.read(); djayAir = new DjayOnAir(); this.djayKey = null; }
          djayActive = false;
          return;
        }
        djayActive = true;
        const track = djay.read();
        const now = performance.now();
        const mix = state.snapshot(now);
        const nativeChannels = mix.decks.filter(d => d.playing && d.identity && now - d.updatedAt < 3000)
          .map(d => d.mixerChannel);
        const deck = djayAir.update(track, Date.now(), mix.channels.filter(ch => !nativeChannels.includes(ch)), mix.a9Fresh);
        this.djayKey = djayAir.currentKey;
        if (track && deck && this.djayKey) this.options.onTrack("djay", "djay deck " + deck + " · " + track.artist + " – " + track.title, this.djayKey);
      }, 1000);
      this.timers.push(presence, music, history); this.timers.forEach((t) => t.unref());
      await this.serato.poll();
    } catch (error) { await this.stop(); throw error; }
  }
  currentTrackKey(): string | null { return this.currentNative() ?? this.djayKey ?? (this.seratoRunning ? this.serato?.currentTrackKey() ?? null : null); }
  async stop(): Promise<void> {
    this.running = false; ++this.epoch; this.currentNative = () => null; this.seratoRunning = false; this.djayKey = null;
    this.controls.reset();
    this.timers.forEach(clearInterval); this.timers = [];
    this.retries.forEach(clearTimeout); this.retries.clear();
    this.serato?.close(); this.serato = null;
    for (const socket of this.sockets) { try { socket.close(); } catch {} } this.sockets = [];
    const child = this.child; this.child = null;
    if (child && child.exitCode === null) {
      await new Promise<void>((resolve) => {
        const kill = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 1500);
        child.once("exit", () => { clearTimeout(kill); resolve(); });
        child.kill("SIGTERM");
      });
    }
  }
}
