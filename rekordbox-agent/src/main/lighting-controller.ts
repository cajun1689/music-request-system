import * as dgram from "dgram";
import * as os from "os";
import { randomBytes, randomInt } from "crypto";
import { performance } from "perf_hooks";
import { LightingReply, LightingOperation, LIGHTING_REPLY_PORT, LIGHTING_COMMAND_PORT, lightingCommand, oscCommand, parseLightingReply, parseMAPalette, privateIPv4 } from "./lighting-protocol";

export interface LightingNetwork { name: string; address: string; broadcast: string; netmask: string; mac: string }
const BEACON_PREFIX = Buffer.from("FNMVIS1|", "ascii");
function sameNetwork(a: LightingNetwork, b: LightingNetwork): boolean {
  return a.name === b.name && a.address === b.address && a.netmask === b.netmask
    && a.broadcast === b.broadcast && a.mac?.toLowerCase() === b.mac?.toLowerCase();
}
function sameSubnet(address: string, network: LightingNetwork): boolean {
  const a = address.split(".").map(Number), b = network.address.split(".").map(Number), mask = network.netmask.split(".").map(Number);
  return a.length === 4 && b.length === 4 && mask.length === 4 && a.every((octet, i) => (octet & mask[i]) === (b[i] & mask[i]));
}
export function lightingNetworks(): LightingNetwork[] {
  const result: LightingNetwork[] = [];
  for (const [name, rows] of Object.entries(os.networkInterfaces())) for (const r of rows ?? []) {
    if (r.internal || r.family !== "IPv4" || !privateIPv4(r.address) || /^(utun|awdl|llw)/.test(name)) continue;
    const a = r.address.split(".").map(Number), m = r.netmask.split(".").map(Number);
    result.push({ name, address: r.address, netmask: r.netmask, mac: r.mac,
      broadcast: a.map((v, i) => (v | (255 ^ m[i])) & 255).join(".") });
  }
  return result;
}
/** Local display only. Track IDs, names and fader positions never enter VisualLease. */
export interface DeckReadout {
  channel: 2 | 3; player: number;
  fader: number | null; onAir: boolean | null;
  playing: boolean | null; identified: boolean;
}
type BuildUpStatus = "ready" | "idle" | "unavailable" | "runway" | "mirror" | "cascade" | null;
function buildUpStatus(result: string): BuildUpStatus {
  switch (result) {
    case "build_ready": return "ready";
    case "build_idle": return "idle";
    case "build_runway": return "runway";
    case "build_mirror": return "mirror";
    case "build_cascade": return "cascade";
    default: return "unavailable";
  }
}
export interface LightingStatus {
  enabled: boolean; state: "off" | "searching" | "standby" | "ready" | "migration" | "error";
  address: string | null; station: string | null; owner: string | null; timer: boolean; colors: boolean;
  opening: boolean; disco: "ready" | "active" | "unavailable" | null;
  buildup: BuildUpStatus;
  clubBank?: "first" | "peak" | "idle" | "unsupported";
  guest?: boolean;
  sharing?: "ready" | "waiting" | "active";
  inviteCode?: string;
  deckReadout?: DeckReadout[];
  bpm: number | null; tempoSource: string | null; a9Fresh: boolean; a9USB: boolean; a9NetworkEQ: boolean; lastTrack: string | null; error: string | null;
}
/** Only the music lease holder can drive visuals. No track identifiers leave the app. */
export interface VisualLease {
  network: LightingNetwork; consoleAddress: string; generation: number;
  track: number; bpm: number | null;
}
export interface MusicConnectors { start(network: LightingNetwork): Promise<void>; stop(): Promise<void>; currentTrackKey?(): string | null }
export interface LightingControllerOptions {
  connectors: MusicConnectors;
  onStatus: (status: LightingStatus) => void;
  onPalette?: (source: string, report: string) => void;
  onBoothBeacon?: (data: Buffer, source: string, port: number) => void;
  networkInterfaces?: () => LightingNetwork[];
  guestInterfaces?: () => LightingNetwork[];
  legacyNeedsMigration?: () => boolean;
  label?: string;
  replyPort?: number;
  commandPort?: number;
  socketFactory?: () => dgram.Socket;
  requestTimeoutMs?: number;
}
const id = () => randomBytes(16).toString("hex");
export class LightingController {
  readonly ownerId = id();
  private socket: dgram.Socket | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;
  private pending = new Map<string, { address: string; resolve: (r: LightingReply & { address: string }) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private network: LightingNetwork | null = null;
  private current: LightingStatus = { enabled: false, state: "off", address: null, station: null, owner: null, timer: false, colors: false, opening: false, disco: null, buildup: null, bpm: null, tempoSource: null, a9Fresh: false, a9USB: false, a9NetworkEQ: false, lastTrack: null, error: null };
  private epoch = 0;
  private busy = false;
  private owned = false;
  private visualLeaseUntil = 0;
  private visualGeneration = 0;
  private visualTrack = 0;
  private visualBpm: number | null = null;
  private connectorRunning = false;
  private utilityBusy = false;
  private sceneRequest = 0;
  private scenePending = false;
  private openingTrack: string | null = null;
  private lastTempoAt = 0;
  private lastTrackAt = -Infinity;
  constructor(private options: LightingControllerOptions) {}
  getStatus(): LightingStatus { return { ...this.current }; }
  getVisualLease(): VisualLease | null {
    if (!this.current.enabled || !this.owned || !this.connectorRunning || this.current.state !== "ready"
        || !this.network || !this.current.address || Date.now() >= this.visualLeaseUntil) return null;
    return { network: this.network, consoleAddress: this.current.address, generation: this.visualGeneration,
      track: this.visualTrack, bpm: this.visualBpm };
  }
  private emit(patch: Partial<LightingStatus> = {}): void {
    Object.assign(this.current, patch);
    if (this.current.state !== "ready") {
      this.current.inviteCode = undefined;
      this.current.sharing = undefined;
      this.current.disco = null;
      this.current.buildup = null;
      this.current.clubBank = undefined;
      delete this.current.deckReadout;
    }
    this.options.onStatus(this.getStatus());
  }
  private networks(): LightingNetwork[] { return (this.options.networkInterfaces ?? lightingNetworks)(); }
  private guestNetworks(): LightingNetwork[] {
    return this.options.guestInterfaces?.() ?? this.networks();
  }
  private canPlay(): boolean { return this.owned || this.current.guest === true; }
  async shareLights(open: boolean): Promise<LightingStatus> {
    if (!this.owned || this.current.state !== "ready" || !this.current.address || !this.network) {
      throw new Error("The music DJ needs to connect to the MA first.");
    }
    const epoch = this.epoch;
    const code = open ? randomInt(10000000,100000000).toString() : "";
    const reply = await this.request(open ? "invite" : "unshare", this.current.address, this.network, code);
    if (epoch !== this.epoch || !this.owned || reply.owner !== this.ownerId ||
        reply.result !== (open ? "invited" : "unshared")) throw new Error("Check the sharing update on the booth MA.");
    ++this.sceneRequest;
    this.emit({ sharing: open ? "waiting" : "ready", inviteCode: code || undefined, error: null });
    return this.getStatus();
  }
  async joinLights(code: string): Promise<LightingStatus> {
    if (!/^\d{8}$/.test(code)) throw new Error("Enter the eight-digit code from the music DJ.");
    if (this.utilityBusy || this.scenePending || this.busy ||
        (this.current.enabled && this.current.state !== "standby")) throw new Error("Turn off Music connectors before joining.");
    const networks = this.guestNetworks();
    const network = networks.find(n=>/^10\.10\.1\./.test(n.address)) ?? networks.find(n=>/^192\.168\.2\./.test(n.address));
    if (!network) throw new Error("Connect to the booth LAN or club Wi-Fi before joining.");
    if (this.current.enabled) await this.disable();
    const address = "10.10.1.241";
    const epoch = ++this.epoch;
    this.busy = true;
    try {
      await this.open();
      const reply = await this.request("join", address, network, code);
      if (epoch !== this.epoch || reply.owner !== this.ownerId || reply.result !== "shared" || reply.sharedBpm === undefined) {
        throw new Error("Code expired or already used. Ask the music DJ for a new code.");
      }
      this.network = network;
      this.emit({ guest: true, state: "ready", enabled: true, address, station: reply.station,
        owner: reply.ownerLabel, error: null, timer: reply.timer, colors: reply.colors, opening: reply.opening,
        bpm: reply.sharedBpm || null, tempoSource: "Music DJ", lastTrack: null });
      this.interval = setInterval(() => void this.tick(), 2000);
      this.interval.unref();
    } catch (error) {
      if (epoch === this.epoch) this.closeSocket();
      throw error;
    } finally { this.busy = false; }
    await this.tick();
    return this.getStatus();
  }
  private async open(): Promise<void> {
    if (this.socket) return;
    const socket = (this.options.socketFactory ?? (() => dgram.createSocket("udp4")))();
    this.socket = socket;
    socket.on("message", (data, info) => {
      if (this.socket !== socket || !privateIPv4(info.address)) return;
      if (data.subarray(0, BEACON_PREFIX.length).equals(BEACON_PREFIX)) {
        const lease = this.getVisualLease();
        if (this.options.onBoothBeacon && lease && sameSubnet(info.address, lease.network)
            && data.length > BEACON_PREFIX.length && data.every(byte => byte >= 32 && byte <= 126)) {
          try {
            Promise.resolve(this.options.onBoothBeacon(data, info.address, info.port)).catch(() => {});
          } catch { /* Keep lighting independent. */ }
        }
        return;
      }
      const reply = parseLightingReply(data);
      if (!reply) {
        if (!this.options.onPalette || this.getVisualLease()?.consoleAddress !== info.address) return;
        const report = parseMAPalette(data);
        if (report) {
          try { this.options.onPalette(info.address, report); } catch { /* Visuals cannot interrupt lighting. */ }
        }
        return;
      }
      const wait = this.pending.get(reply.nonce); if (!wait || (wait.address !== "*" && wait.address !== info.address)) return;
      this.pending.delete(reply.nonce); clearTimeout(wait.timer); wait.resolve({ ...reply, address: info.address });
    });
    await new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => { socket.removeListener("listening", ready); reject(error); };
      const ready = () => { socket.removeListener("error", fail); socket.setBroadcast(true); resolve(); };
      socket.once("error", fail); socket.once("listening", ready); socket.bind(this.options.replyPort ?? LIGHTING_REPLY_PORT);
    }).catch((e) => { try { socket.close(); } catch {} if (this.socket === socket) this.socket = null; throw e; });
    socket.on("error", (e) => { this.emit({ error: `Lighting network: ${e.message}` }); });
  }
  private request(op: LightingOperation, address: string, network: LightingNetwork, payload = "", discover = false): Promise<LightingReply & { address: string }> {
    const socket = this.socket; if (!socket) return Promise.reject(new Error("Lighting is off"));
    const nonce = id();
    const command = lightingCommand(op, this.ownerId, nonce, network.address, this.options.label ?? os.hostname(), payload);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(nonce); reject(new Error("MA did not acknowledge the lighting request")); }, this.options.requestTimeoutMs ?? 2500);
      this.pending.set(nonce, { address: discover ? "*" : address, resolve, reject, timer });
      socket.send(oscCommand(command), this.options.commandPort ?? LIGHTING_COMMAND_PORT, address, (error) => {
        if (error && this.pending.delete(nonce)) { clearTimeout(timer); reject(error); }
      });
    });
  }
  async find(manualAddress = ""): Promise<LightingStatus> {
    if (this.current.guest) return this.getStatus();
    if (this.utilityBusy) throw new Error("A lighting control is still finishing");
    if (manualAddress && !privateIPv4(manualAddress)) throw new Error("Enter a private MA IPv4 address");
    if (this.current.enabled) { await this.tick(manualAddress); return this.getStatus(); }
    const epoch = ++this.epoch;
    await this.open();
    try {
      await this.discover(manualAddress, epoch);
      return this.getStatus();
    } finally {
      // A disconnected Find MA may be followed by a different adapter selection.
      if (!this.current.enabled && epoch === this.epoch) { this.network = null; this.closeSocket(); }
    }
  }
  private async discover(manualAddress: string, epoch: number): Promise<boolean> {
    const networks = this.networks(); if (!networks.length) throw new Error("Connect this Mac to the DJ network");
    const targets = networks.flatMap((network) => {
      const result = [{ network, target: network.broadcast, broadcast: true }];
      const known = manualAddress || this.current.address;
      if (known && sameSubnet(known, network)) result.unshift({ network, target: known, broadcast: false });
      return result;
    });
    const attempts = targets.map(async ({ network, target, broadcast }) => {
      const reply = await this.request("hello", target, network, "", broadcast);
      // MA queues SendOSC and shares its destination row. Parallel discovery
      // can deliver a virtual-adapter nonce to the physical LAN address.
      // Select the adapter by the replying MA's subnet, not just that nonce.
      const selected = sameSubnet(reply.address, network) ? network : networks.find((candidate) => sameSubnet(reply.address, candidate));
      if (!selected) throw new Error("Connect to the same local lighting network as the booth MA");
      return { network: selected, reply };
    });
    let found: Awaited<typeof attempts[number]>;
    try { found = await Promise.any(attempts); } catch { throw new Error("MA not found. The booth needs the DJ Bridge plugin and OSC feedback setup."); }
    if (epoch !== this.epoch) return false;
    this.network = { ...found.network };
    this.emit({ address: found.reply.address, station: found.reply.station, owner: found.reply.ownerLabel === "-" ? null : found.reply.ownerLabel,
      timer: found.reply.timer, colors: found.reply.colors, opening: found.reply.opening, error: null });
    return true;
  }
  async enable(): Promise<LightingStatus> {
    if (this.utilityBusy) throw new Error("A lighting control is still finishing");
    if (this.current.enabled) return this.getStatus();
    ++this.epoch; this.emit({ enabled: true, state: "searching", error: null });
    try { await this.open(); } catch (e) { await this.disable(); throw e; }
    this.interval = setInterval(() => void this.tick(), 4000); this.interval.unref();
    await this.tick(); return this.getStatus();
  }
  private async tick(manualAddress = ""): Promise<void> {
    if (!this.current.enabled || this.busy) return;
    this.busy = true; const epoch = this.epoch;
    try {
      // An interface can disappear or change IP even while the MA still
      // responds via another route. Drop this lease before rediscovery.
      const active = this.network;
      const guest = this.current.guest === true;
      if (this.socket && active && !(guest ? this.guestNetworks() : this.networks()).some(n => sameNetwork(active, n))) {
        throw new Error("Booth adapter changed. Reconnecting to the MA.");
      }
      if (!active || !this.current.address || manualAddress) await this.discover(manualAddress, epoch);
      if (epoch !== this.epoch || !this.network || !this.current.address) return;
      // Use the start of the request, not the time the reply arrives. Never
      // extend the visual sender past a lease after a laptop sleeps.
      const sentAt = Date.now();
      const reply = await this.request(guest ? "guest" : this.owned ? "heartbeat" : "claim", this.current.address, this.network);
      if (epoch !== this.epoch) return;
      this.emit({ timer: reply.timer, colors: reply.colors, opening: reply.opening, owner: reply.ownerLabel, error: null });
      if (guest) {
        if (reply.result !== "shared" || reply.owner !== this.ownerId || reply.sharedBpm === undefined) throw new Error("Light sharing ended. Get a new code to rejoin.");
        this.emit({ bpm: reply.sharedBpm || null });
      } else {
        if (reply.owner !== this.ownerId || !["claimed", "heartbeat"].includes(reply.result)) {
          this.owned = false; await this.stopConnectors(); this.emit({ state: "standby", a9USB: false, a9NetworkEQ: false, a9Fresh: false, tempoSource: null, bpm: null, error: reply.result === "busy" ? null : `MA: ${reply.result}` }); return;
        }
        if (!this.owned || Date.now() >= this.visualLeaseUntil) {
          this.visualGeneration++;
          this.visualTrack = 0;
          this.visualBpm = null;
        }
        this.visualLeaseUntil = sentAt + reply.leaseSeconds * 1000;
        this.owned = true;
        if (this.options.legacyNeedsMigration?.()) { this.emit({ state: "migration" }); return; }
        if (!this.connectorRunning) {
          // Mark before awaiting so disable can stop an in-flight startup too.
          this.connectorRunning = true;
          await this.options.connectors.start(this.network);
          if (epoch !== this.epoch) { await this.stopConnectors(); return; }
        }
        if (this.current.opening && this.openingTrack === null) this.openingTrack = this.options.connectors.currentTrackKey?.() ?? null;
        this.emit({ state: "ready" });
      }
      // Keep the v1 heartbeat compatible. This optional read must never hold up
      // lease renewal, interfere with an operator request, or start playback.
      if (!this.scenePending && !this.utilityBusy) {
        const scene = this.sceneRequest, network = this.network, address = this.current.address;
        const current = (status: LightingReply) => this.epoch === epoch && scene === this.sceneRequest &&
          this.network === network && this.current.address === address && this.canPlay() &&
          this.current.state === "ready" && status.owner === this.ownerId;
        void this.request("hello", address, network, "disco").then(async status => {
          if (!current(status)) return;
          const disco = status.result === "disco_active" ? "active" : status.result === "disco_ready" ? "ready" : "unavailable";
          if (disco !== this.current.disco) this.emit({ disco });
          const bank = await this.request("hello", address, network, "buildup");
          if (!current(bank)) return;
          const buildup = buildUpStatus(bank.result);
          if (buildup !== this.current.buildup) this.emit({ buildup });
          if (!guest) {
            const sharing = await this.request("hello", address, network, "sharing");
            if (!current(sharing)) return;
            const state = sharing.result === "sharing_active" ? "active" : sharing.result === "sharing_open" ? "waiting" :
              sharing.result === "sharing_ready" ? "ready" : undefined;
            if (state !== this.current.sharing) this.emit({ sharing: state,
              inviteCode: state === "waiting" ? this.current.inviteCode : undefined });
          }
          const response = await this.request("hello", address, network, "banks");
          if (!current(response)) return;
          const clubBank = response.result === "bank_peak" ? "peak" : response.result === "bank_first" ? "first"
            : response.result === "bank_idle" ? "idle" : "unsupported";
          if (clubBank !== this.current.clubBank) this.emit({ clubBank });
        }).catch(() => {}); // Refresh on the next successful heartbeat.
      }
    } catch (error) {
      if (epoch === this.epoch) {
        if (this.current.guest) {
          await this.disable();
          this.emit({ error: (error as Error).message });
          return;
        }
        this.owned = false; await this.stopConnectors(); this.network = null;
        this.emit({ state: "searching", error: String((error as Error).message), bpm: null, tempoSource: null, a9Fresh: false, a9USB: false, a9NetworkEQ: false });
      }
    } finally { this.busy = false; }
  }
  async migrated(): Promise<void> { await this.tick(); }
  async startClub(scene: "start" | "early_clean" | "disco" | "buildup" | "resume" | "peak" | "downshift" = "start"): Promise<LightingStatus> {
    if (this.utilityBusy || this.scenePending) throw new Error("A lighting control is still finishing");
    if (scene === "disco" && !this.current.enabled) throw new Error("Connect lighting before using Disco Ball.");
    const switchBank = scene === "peak" || scene === "downshift";
    if (switchBank && (!this.current.enabled || this.current.opening || this.current.disco === "active" ||
        !["peak","first"].includes(this.current.clubBank ?? ""))) throw new Error("Wait for an active Club Night bank on the updated booth.");
    const bankAction = scene === "buildup" || scene === "resume";
    if (bankAction && !this.current.enabled) throw new Error("Connect lighting before using Build Up.");
    const mine = ++this.sceneRequest;
    const wasEnabled = this.current.enabled;
    this.scenePending = true;
    let epoch = this.epoch;
    const assertCurrent = () => {
      if (this.epoch !== epoch || this.sceneRequest !== mine) throw new Error("Lighting action was superseded");
    };
    try {
      if (!wasEnabled) { await this.enable(); epoch = this.epoch; }
      assertCurrent();
      if (!this.canPlay() || this.current.state !== "ready" || !this.network || !this.current.address) {
        throw new Error("Connect lighting and acquire control before starting the scene");
      }
      const { address } = this.current;
      const network = this.network;
      if (switchBank) {
        const current = (answer: LightingReply) => {
          assertCurrent();
          if (!this.canPlay() || this.current.state !== "ready" || this.network !== network ||
              this.current.address !== address || answer.owner !== this.ownerId) throw new Error("Lighting control changed. Check the booth.");
        };
        const probe = await this.request("hello", address, network, "banks");
        current(probe);
        if (!["bank_first", "bank_peak"].includes(probe.result)) throw new Error("Wait for an active Club Night bank on the updated booth.");
        const answer = await this.request(scene, address, network);
        current(answer);
        const clubBank = scene === "peak" ? "peak" : "first";
        if (answer.result !== "bank_" + clubBank) throw new Error("The booth did not confirm the bank change. Check the active look.");
        this.emit({ clubBank, timer: answer.timer, colors: answer.colors, opening: answer.opening, error: null });
        return this.getStatus();
      }
      if (scene === "buildup") {
        if (this.current.opening || this.current.disco === "active") throw new Error("Wait for Club Night to resume before building.");
        const bpm = this.current.bpm;
        if (!bpm || !Number.isFinite(bpm) || bpm < 30 || bpm > 225) throw new Error("Waiting for a live A9 or CDJ tempo.");
        if (this.current.buildup === "unavailable" || !this.current.buildup) throw new Error("Check the Build Up update on the booth MA.");
      } else if (scene === "disco") {
        const probe = await this.request("hello", address, network, "disco");
        assertCurrent();
        if (!this.canPlay() || this.network !== network || this.current.address !== address || probe.owner !== this.ownerId) {
          throw new Error("Reconnect to the booth and acquire lighting control first.");
        }
        if (probe.result === "disco_active") {
          this.emit({ disco: "active" });
          return this.getStatus();
        }
        if (probe.result !== "disco_ready") throw new Error("Install the Disco Ball update on the booth MA first.");
        if (probe.opening) throw new Error("Wait for the opening to finish before using Disco Ball.");
      } else if (scene === "early_clean") {
        const probe = await this.request("hello", address, network, "early_clean");
        assertCurrent();
        if (probe.result !== "early_clean_ready") throw new Error("Install the Early Clean scene and DJ Bridge update on the booth MA first.");
      }
      const openingTrack = scene === "start" ? this.options.connectors.currentTrackKey?.() ?? null : null;
      const discoReturn = scene === "start" && this.current.disco === "active" && (this.current.sharing || this.current.guest);
      const reply = discoReturn ? await this.request("resume", address, network, "disco") : await this.request(scene, address, network);
      assertCurrent();
      if (bankAction) {
        if (!this.canPlay() || reply.owner !== this.ownerId || this.network !== network || this.current.address !== address) {
          throw new Error("Lighting control changed. Check the booth before retrying.");
        }
        const buildup = buildUpStatus(reply.result);
        if (scene === "resume" && reply.result === "resumed") {
          this.emit({ buildup: "ready", opening: false, timer: reply.timer, colors: reply.colors });
        } else if (scene === "buildup" && (buildup === "runway" || buildup === "mirror" || buildup === "cascade")) {
          this.emit({ buildup, timer: reply.timer, colors: reply.colors });
        } else {
          if (reply.result === "build_idle") throw new Error("Start Club Night and wait for movement first.");
          if (reply.result === "build_no_tempo") throw new Error("Waiting for A9 tempo on the booth MA.");
          if (reply.result === "busy_start") throw new Error("Wait for the current transition to finish.");
          throw new Error("The booth could not confirm Build Up. Check the MA before retrying.");
        }
        return this.getStatus();
      }
      if (scene === "disco") {
        if (reply.result === "disco_idle") throw new Error("Start Club Night and wait for movement before using Disco Ball.");
        if (reply.result === "busy_start") throw new Error("Wait for the opening to finish before using Disco Ball.");
        if (reply.result === "disco_unavailable") throw new Error("Check the Disco Ball position on the booth MA.");
        if (reply.result !== "disco_active" || !this.canPlay() || reply.owner !== this.ownerId || this.network !== network || this.current.address !== address) {
          throw new Error("The booth could not confirm Disco Ball. Check the MA before trying again.");
        }
      } else if (scene === "start" ? !["started", "resumed"].includes(reply.result) : reply.result !== "early_clean") {
        throw new Error(`MA could not start the scene: ${reply.result}`);
      }
      this.openingTrack = reply.result === "started" ? openingTrack : null;
      const released = reply.result === "resumed" || this.current.disco === "active";
      this.emit({ timer: reply.timer, colors: reply.colors, opening: reply.opening,
        clubBank: undefined,
        buildup: this.current.buildup === "unavailable" ? "unavailable" : "idle",
        disco: scene === "disco" ? "active" : released ? "ready" : this.current.disco });
      return this.getStatus();
    } catch (error) {
      if (scene === "early_clean" && !wasEnabled && this.epoch === epoch && this.sceneRequest === mine) await this.disable();
      throw error;
    } finally {
      this.scenePending = false;
    }
  }
  async control(action: "stop" | "white" | "fog"): Promise<LightingStatus> {
    if (action === "fog" && this.current.guest) throw new Error("Fog Burst stays with the music DJ.");
    if (action !== "stop" && action !== "white" && action !== "fog") throw new Error("Unknown lighting control");
    if (this.utilityBusy) throw new Error("A lighting control is still finishing");
    if (action === "stop" || action === "white") ++this.sceneRequest;
    this.utilityBusy = true;
    const temporary = !this.current.enabled;
    const epoch = temporary ? ++this.epoch : this.epoch;
    let claimed = false;
    try {
      // Steady white and blackout must also work with music connectors off.
      // Borrow a short lease without starting the receiver or its pollers.
      if (temporary) {
        await this.open();
        if (!await this.discover("", epoch)) throw new Error("Lighting connection changed");
        const claim = await this.request("claim", this.current.address!, this.network!);
        if (claim.owner !== this.ownerId || claim.result !== "claimed") throw new Error("Another DJ controls the lights. Use the booth buttons or wait for handoff.");
        claimed = true;
      } else if (!this.canPlay()) throw new Error("Acquire lighting control first, or use the booth buttons");
      if (epoch !== this.epoch || !this.network || !this.current.address) throw new Error("Lighting connection changed");
      if (action === "fog") {
        const probe = await this.request("hello", this.current.address, this.network, "fog");
        if (probe.result !== "fog_ready") throw new Error("Install the Fog Burst update on the booth MA first.");
        if (epoch !== this.epoch || !this.network || !this.current.address) throw new Error("Lighting connection changed");
      }
      const reply = await this.request(action, this.current.address, this.network);
      if (epoch !== this.epoch) throw new Error("Lighting connection changed");
      const expected = { stop: "stopped", white: "white", fog: "fog_started" }[action];
      if (reply.result === "fog_busy") throw new Error("The booth already has a fog burst running.");
      if (reply.result === "fog_master_low") throw new Error("Full fog requires the booth grand master at 100%.");
      if (reply.result !== expected) throw new Error(`MA: ${reply.result}`);
      if (action !== "fog") this.openingTrack = null;
      this.emit({ timer: reply.timer, colors: reply.colors, opening: reply.opening, error: null,
        clubBank: action === "fog" ? this.current.clubBank : undefined,
        buildup: action === "fog" || this.current.buildup === "unavailable" ? this.current.buildup : "idle",
        disco: action !== "fog" && this.current.disco === "active" ? "ready" : this.current.disco });
    } finally {
      if (temporary && epoch === this.epoch) {
        if (claimed && this.network && this.current.address) await this.request("release", this.current.address, this.network).catch(() => null);
        this.closeSocket(); this.network = null; this.emit({ owner: null });
      }
      this.utilityBusy = false;
    }
    return this.getStatus();
  }
  async finishOpening(): Promise<LightingStatus> {
    if (!this.canPlay() || !this.current.enabled || !this.network || !this.current.address) throw new Error("Connect lighting first");
    const epoch = this.epoch;
    const reply = await this.request("normal", this.current.address, this.network);
    if (epoch !== this.epoch) throw new Error("Lighting was disabled");
    if (reply.result !== "normal") throw new Error(`MA: ${reply.result}`);
    this.emit({ opening: reply.opening, timer: reply.timer, colors: reply.colors }); return this.getStatus();
  }
  musicStatus(patch: Pick<Partial<LightingStatus>, "bpm" | "tempoSource" | "a9Fresh" | "a9USB" | "a9NetworkEQ" | "deckReadout" | "lastTrack" | "error">): void {
    if (this.current.enabled && this.owned) {
      if (patch.bpm !== undefined) this.visualBpm = patch.bpm;
      this.emit(patch);
    }
  }
  tempo(bpm: number): void {
    const now = performance.now();
    if (!this.owned || !this.current.enabled || !this.network || !this.current.address || now - this.lastTempoAt < 500 || bpm < 30 || bpm > 225 || !Number.isFinite(bpm)) return;
    this.lastTempoAt = now;
    void this.request("tempo", this.current.address, this.network, bpm.toFixed(3)).catch(() => {});
  }
  track(source: "cdj" | "serato" | "djay", description: string, key = description): void {
    const now = performance.now();
    if (!this.owned || !this.current.enabled || !this.network || !this.current.address || now - this.lastTrackAt < 5000) return;
    if (this.current.opening) {
      if (this.openingTrack === null) { this.openingTrack = key; this.emit({ lastTrack: "Opening song: " + description }); return; }
      if (this.openingTrack === key) return;
    }
    this.lastTrackAt = now;
    const epoch = this.epoch;
    const generation = this.visualGeneration;
    // Installed MA shows use track_serato for computer playback and track_cdj for native decks.
    const boothSource = source === "djay" ? "serato" : source;
    void this.request("track", this.current.address, this.network, boothSource).then((reply) => {
      if (epoch === this.epoch && this.current.enabled && this.owned && reply.result === "track") {
        // Count the on-air/played event once. Loading a track, discovery and
        // the first track of the timed intro must never advance a playlist.
        if (!reply.opening && reply.owner === this.ownerId && generation === this.getVisualLease()?.generation) {
          this.visualTrack++;
        }
        this.emit({ lastTrack: description, colors: reply.colors, opening: reply.opening, timer: reply.timer });
      }
    }).catch(() => {});
  }
  private async stopConnectors(): Promise<void> {
    if (this.connectorRunning) { this.connectorRunning = false; await this.options.connectors.stop(); }
  }
  private closeSocket(): void {
    for (const wait of this.pending.values()) { clearTimeout(wait.timer); wait.reject(new Error("Lighting connection closed")); }
    this.pending.clear(); const socket = this.socket; this.socket = null; try { socket?.close(); } catch {}
  }
  async disable(): Promise<LightingStatus> {
    ++this.epoch; if (this.interval) clearInterval(this.interval); this.interval = null;
    const release = this.canPlay() && this.network && this.current.address
      ? this.request(this.current.guest ? "leave" : "release", this.current.address, this.network).catch(() => null) : Promise.resolve(null);
    this.owned = false; this.emit({ enabled: false, guest: false, sharing: undefined, inviteCode: undefined,
      state: "off", bpm: null, tempoSource: null, a9Fresh: false, a9USB: false, a9NetworkEQ: false, error: null });
    await this.stopConnectors(); await release; this.network = null; this.closeSocket(); return this.getStatus();
  }
  canChangeAdapter(): boolean { return !this.current.enabled && !this.utilityBusy && !this.socket; }
  canMigrate(): boolean { return this.owned && this.current.state === "migration"; }
  remoteUrl(): string {
    if (!this.current.address || !privateIPv4(this.current.address)) throw new Error("Find the booth MA first");
    return `http://${this.current.address}:8080/`;
  }
}
