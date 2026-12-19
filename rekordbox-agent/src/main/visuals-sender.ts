import { BoothRoute } from "./booth-route";
import { normalizeMac } from "./visuals-discovery";
import { randomBytes } from "crypto";
import * as dgram from "dgram";
import * as net from "net";
import { performance } from "perf_hooks";
import type { A9Controls } from "./lighting-connectors";
import type { VisualLease } from "./lighting-controller";
import { oscString, privateIPv4, validMAPalette } from "./lighting-protocol";

export const VISUALS_PORT = 9160;
const DEFAULT_A9: A9Controls = { fx: 0, depth: 0, effect: -1, low: -1, mid: -1, high: -1, cross: -1 };
const FRAME_MS = 50;
const HEARTBEAT_MS = 1000;
const MA_CUE_MS = 3800;

function integer(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}
function validControls(a9: A9Controls): boolean {
  return integer(a9.fx, 0, 1) && integer(a9.depth, 0, 127)
    && [a9.effect, a9.low, a9.cross, a9.mid, a9.high].every((v) => integer(v, -1, 127));
}
function bpmField(bpm: number | null): string {
  return bpm && Number.isFinite(bpm) && bpm >= 30 && bpm <= 225 ? String(Number(bpm.toFixed(3))) : "0";
}

/** Exact wire contract for the Windows listener. No track labels, library paths or DJ identity. */
export function encodeVisualDJ(session: string, sequence: number, track: number,
  bpm: number | null, a9: A9Controls): Buffer {
  if (typeof session !== "string" || !/^[a-zA-Z0-9]{1,32}$/.test(session) || !integer(sequence, 1, 2147483647)
      || !integer(track, 0, 2147483647) || !validControls(a9)) throw new Error("Invalid visuals snapshot");
  const value = ["v2", session, sequence, track, bpmField(bpm), a9.fx, a9.depth, a9.effect, a9.low, a9.cross, a9.mid, a9.high].join("|");
  return Buffer.concat([oscString("/fnm/dj"), oscString(",s"), oscString(value)]);
}

export function validVisualAddress(address: string, lease: VisualLease): boolean {
  const { network, consoleAddress } = lease;
  if (!privateIPv4(address) || !privateIPv4(network.address) || !privateIPv4(consoleAddress)
      || address === consoleAddress || address === network.address || address === network.broadcast
      || net.isIP(network.netmask) !== 4) return false;
  const mask = network.netmask.split(".").map(Number);
  const bits = mask.map(octet => octet.toString(2).padStart(8, "0")).join("");
  if (!/^1+0{2,}$/.test(bits)) return false;
  const local = network.address.split(".").map(Number);
  const base = local.map((v, i) => v & mask[i]);
  const broadcast = base.map((v, i) => v | (255 ^ mask[i]));
  return address !== base.join(".") && address !== broadcast.join(".")
    && [address, consoleAddress].every(ip => ip.split(".").every((v, i) => (Number(v) & mask[i]) === base[i]));
}

interface VisualStatus {
  address: string;
  state: "off" | "waiting" | "sending" | "error";
  detail: string;
  eq?: [number, number, number];
}
interface Options {
  lease: () => VisualLease | null;
  onStatus: (status: VisualStatus) => void;
  socketFactory?: () => dgram.Socket;
  now?: () => number;
  lookup?: (address: string) => string | Promise<string>;
  onResolved?: (ip: string) => void;
}

/** A read-only consumer of the current MA lease. Never opens a lighting socket or sends a command to MA. */
export class VisualsSender {
  private status: VisualStatus = { address: "", state: "off", detail: "" };
  private interval: ReturnType<typeof setInterval> | null = null;
  private socket: dgram.Socket | null = null;
  private scope = "";
  private mac = "";
  private route: BoothRoute | null = null;
  private retryAt = -Infinity;
  private now() { return this.options.now?.() ?? performance.now(); }
  onBoothBeacon(data: Buffer, source: string, port: number) {
    if (this.bound && this.interval) return this.route?.receive(data, source, port);
  }
  private session = "";
  private generation = 0;
  private sequence = 0;
  private bound = false;
  // Last local UDP completion. The receiver's Track counter is checked separately.
  private sentFrame: { sequence: number; track: number } | null = null;
  private cue = "";
  private cueUntil = 0;
  private lastSent = -Infinity;
  private lastTrack = -1;
  private lastBpm = "";
  private changed = false;
  private a9 = DEFAULT_A9;
  constructor(private options: Options) {}

  getStatus(): VisualStatus { return { ...this.status }; }

  private publish(state: VisualStatus["state"], detail = "", eq?: VisualStatus["eq"]): void {
    if (state === this.status.state && detail === this.status.detail &&
        !eq?.some((value, i) => value !== this.status.eq?.[i])) return;
    this.status = { address: this.status.address, state, detail, eq };
    // A hidden or destroyed renderer cannot affect either show.
    try { this.options.onStatus(this.getStatus()); } catch {}
  }

  private publishSending(eq = this.status.eq): void {
    if (!this.sentFrame) return;
    this.publish("sending", (this.mac ? "Receiver MAC verified · " + this.status.address + " · UDP 9160."
      : "Sending UDP 9160. Confirm reception on the Windows PC.") +
      " Track count sent " + this.sentFrame.track + "." + this.cue, eq);
  }

  private scopeOf(lease: VisualLease): string {
    return [lease.consoleAddress, lease.network.address, lease.network.name, lease.network.netmask].join("|");
  }

  start(address: string, mac = ""): VisualStatus {
    if (this.interval) throw new Error("Turn visuals off before changing the destination.");
    const lease = this.options.lease();
    if (!lease) throw new Error("Enable Music connectors and acquire control of the booth MA first.");
    this.mac = normalizeMac(mac);
    if (this.mac && !validVisualAddress(address, lease)) address = "";
    if (!this.mac && (typeof address !== "string" || address.length > 15 || !validVisualAddress(address, lease))) {
      throw new Error("Enter the visuals PC’s unicast IPv4 address on the booth network.");
    }
    this.scope = this.scopeOf(lease);
    this.retryAt = -Infinity;
    this.status.address = address;
    this.publish("waiting", "Opening visuals output…");
    this.interval = setInterval(() => this.pump(), FRAME_MS);
    this.interval.unref();
    this.pump();
    return this.getStatus();
  }

  private close(): void {
    this.route?.close();
    this.route = null;
    const socket = this.socket;
    this.socket = null;
    this.bound = false;
    this.sentFrame = null;
    this.cue = "";
    this.cueUntil = 0;
    this.a9 = DEFAULT_A9;
    this.changed = false;
    if (socket) try { socket.close(); } catch {}
  }

  stop(): VisualStatus {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
    this.close();
    this.publish("off");
    return this.getStatus();
  }

  private fail(message: string): void {
    if (this.interval) clearInterval(this.interval);
    this.interval = null;
    this.close();
    this.publish("error", message);
  }

  onA9(controls: A9Controls): void {
    if (!this.socket || !controls || !validControls(controls) || (this.mac && !this.route?.address())) return;
    if (this.a9.fx !== controls.fx || this.a9.depth !== controls.depth || this.a9.effect !== controls.effect
        || this.a9.low !== controls.low || this.a9.cross !== controls.cross
        || this.a9.mid !== controls.mid || this.a9.high !== controls.high) {
      this.a9 = { ...controls };
      this.changed = true;
    }
  }

  // Forward an observed MA report once, preserving its sequence for Windows replay checks.
  onPalette(source: string, report: string): void {
    const socket = this.socket;
    if (!this.interval || !socket || !this.bound || !this.sentFrame || this.status.state !== "sending") return;
    const lease = this.options.lease();
    if (!lease || (this.mac && this.route?.address() !== this.status.address) || source !== lease.consoleAddress || this.generation !== lease.generation
        || this.scopeOf(lease) !== this.scope || !validVisualAddress(this.status.address, lease)
        || !validMAPalette(report)) return;
    const value = "v1|" + this.session + "|" + report.slice(3);
    const packet = Buffer.concat([oscString("/fnm/palette"), oscString(",s"), oscString(value)]);
    // A failed palette datagram must never stop the DJ stream or be retried on a later lease.
    try { socket.send(packet, VISUALS_PORT, this.status.address, () => {}); } catch {}

    // Report what MA sent. As on Windows, a running flow takes precedence over a static palette.
    const [, , , mode, palette, flow] = report.split("|");
    const label = mode !== "club" ? mode : flow !== "0" ? "flow " + flow : "palette " + palette;
    this.cueUntil = (this.options.now?.() ?? performance.now()) + MA_CUE_MS;
    this.cue = " grandMA " + label + ".";
    this.publishSending();
  }

  private socketFailure(message: string): void {
    if (!this.mac) return this.fail(message);
    this.close();
    this.retryAt = this.now() + 2000;
    this.publish("waiting", "Reconnecting to the booth. " + message);
  }

  private open(lease: VisualLease): void {
    this.close();
    this.publish("waiting", "Opening visuals output…");
    this.session = randomBytes(12).toString("hex");
    this.generation = lease.generation;
    this.sequence = 0;
    this.lastSent = -Infinity;
    const socket = this.socket = this.options.socketFactory?.() ?? dgram.createSocket("udp4");
    if (this.mac) {
      this.route = new BoothRoute(this.mac, this.status.address, lease, {
        lease: this.options.lease, now: () => this.now(), lookup: this.options.lookup,
        send: (packet, ip) => {
          if (this.socket !== socket || !this.bound) return;
          try { socket.send(packet, VISUALS_PORT, ip, () => {}); } catch { /* Retry on a fresh beacon. */ }
        },
        verified: ip => {
          if (this.socket !== socket || !this.interval) return;
          this.status.address = ip;
          this.session = randomBytes(12).toString("hex");
          this.sequence = 0;
          this.lastSent = -Infinity;
          this.sentFrame = null;
          this.cue = "";
          this.a9 = DEFAULT_A9;
          this.publish("waiting", "Opening visuals output…");
          try { this.options.onResolved?.(ip); } catch { /* The in-memory route is still usable. */ }
        }
      });
    }
    socket.on("error", error => {
      if (this.socket === socket) this.socketFailure("Visuals output stopped. " + error.message);
    });
    socket.bind(0, lease.network.address, () => {
      if (this.socket === socket) this.bound = true;
    });
  }

  // Sample one fresh snapshot per frame. No queued MIDI events or stale frames on handoff.
  private pump(): void {
    if (!this.interval) return;
    try {
      const lease = this.options.lease();
      if (!lease) {
        this.close();
        this.publish("waiting", "Paused until this Mac owns the booth MA again.");
        return;
      }
      if (this.mac && this.scopeOf(lease) !== this.scope) {
        this.close();
        this.scope = this.scopeOf(lease);
      }
      if (this.scopeOf(lease) !== this.scope) {
        this.fail("Booth network changed. Check the destination and enable visuals again.");
        return;
      }
      if (this.now() < this.retryAt) return;
      if (!this.socket || this.generation !== lease.generation) this.open(lease);
      const socket = this.socket;
      if (!socket || !this.bound) return;
      if (this.mac) {
        this.route?.tick();
        if (!this.route?.address()) {
          this.sentFrame = null;
          this.publish("waiting", "Finding the saved receiver. Check the PC is in MAC mode and allows this Mac.");
          return;
        }
      }
      const now = this.options.now?.() ?? performance.now();
      if (this.cue && now >= this.cueUntil) {
        this.cue = "";
        this.publishSending();
      }
      const bpm = bpmField(lease.bpm);
      const elapsed = now - this.lastSent;
      if (elapsed < FRAME_MS || (elapsed < HEARTBEAT_MS && !this.changed
          && this.lastTrack === lease.track && this.lastBpm === bpm)) return;
      const session = this.session, sequence = ++this.sequence, track = lease.track;
      const packet = encodeVisualDJ(session, sequence, track, lease.bpm, this.a9);
      this.lastTrack = track;
      this.lastBpm = bpm;
      this.lastSent = now;
      this.changed = false;
      const eq: VisualStatus["eq"] = [this.a9.low, this.a9.mid, this.a9.high];
      socket.send(packet, VISUALS_PORT, this.status.address, error => {
        // DHCP can rotate the session on the same socket. Late completions
        // cannot restore its count or overwrite a more recent EQ reading.
        if (this.socket !== socket || this.session !== session || sequence <= (this.sentFrame?.sequence ?? 0) ||
            (this.mac && !this.route?.address())) return;
        const live = this.options.lease();
        if (!live || live.generation !== this.generation || this.scopeOf(live) !== this.scope) return;
        if (error) this.socketFailure("Visuals output stopped. " + error.message);
        else {
          this.sentFrame = { sequence, track };
          this.publishSending(eq);
        }
      });
    } catch (error) {
      this.socketFailure("Visuals output stopped. " + String(error));
    }
  }
}
