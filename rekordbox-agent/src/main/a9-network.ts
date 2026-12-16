import type { A9Input } from "./a9-controls";
import type { LightingNetwork } from "./lighting-controller";
import { privateIPv4 } from "./lighting-protocol";
import { isIPv4 } from "net";

const magic = Buffer.from("Qspt1WmJOL");
const model = Buffer.alloc(19);
model.write("DJM-A9");
const airTimeout = 3000;
const frameTimeout = 1000;

// Read only the A9's two three-band strips. See the public mixer-state field
// descriptions at https://djl-analysis.deepsymmetry.org/djl-analysis/stagehand.html
// and the 248-byte bridge variant documented by SuperTimecodeConverter.
// Return the same internal controller values used by A9Input. No MIDI is sent.
export function decodeA9NetworkEQ(p: Buffer): number[][] | null {
  if (!Buffer.isBuffer(p) || (p.length !== 248 && p.length !== 266) ||
      !p.subarray(0, 10).equals(magic) || p[10] !== 0x39 || !p.subarray(11, 30).equals(model) ||
      (p.length === 266 ? p[30] !== 0x3a || p[31] !== 3 : p[30] === 0x3a)) return null;
  // Reject torn/empty or wrong-device layouts. The unused fourth EQ band
  // varies between formats and must never be mistaken for the A9's MID.
  for (const base of [36, 60, 84, 108]) {
    if (![0, 1, 2, 3, 4, 7, 8, 10].includes(p[base]) ||
        p[base + 9] > 1 || p[base + 10] > 1 || p[base + 12] > 2) return null;
  }
  if (!p.subarray(36, 132).some(v => v !== 0)) return null;
  // Keep FX and the crossfader dry. Only verified EQ fields enter this path.
  const cc = (id: number, index: number) => [0xb0, id, p[index] >>> 1];
  return [cc(7,63), cc(8,64), cc(9,66), cc(14,87), cc(15,88), cc(21,90)];
}

type Air = { channels: number[]; a9Fresh: boolean };
type Network = Pick<LightingNetwork, "address" | "netmask" | "broadcast">;

/** A passive consumer of existing DJ Link messages. No subscription, bridge
 * announcements, additional socket or change of player identity. A normal
 * on-air broadcast alone never means mixer positions are available. */
export class A9NetworkEQ {
  private source = "";
  private airAt = -Infinity;
  private conflictUntil = -Infinity;
  private frameAt = -Infinity;
  private active = false;

  constructor(private network: Network, private controls: A9Input) {}

  private local(ip: string): boolean {
    const n = this.network;
    if (!privateIPv4(ip) || !privateIPv4(n.address) || ip === n.address || ip === n.broadcast ||
        !isIPv4(n.netmask)) return false;
    const mask = n.netmask.split(".").map(Number);
    if (!/^1+0{2,}$/.test(mask.map(m => m.toString(2).padStart(8, "0")).join(""))) return false;
    const local = n.address.split(".").map(Number);
    const peer = ip.split(".").map(Number);
    return peer.every((b,i) => (b & mask[i]) === (local[i] & mask[i])) &&
      peer.some((b,i) => (b & ~mask[i]) !== 0) && peer.some((b,i) => (b | mask[i]) !== 255);
  }

  // Called only for packets already recognized as A9 on-air data. Never
  // reuse controls with a different mixer's channel flags.
  onAir(ip: string, now: number, p: Buffer): void {
    if (!this.local(ip) || (p.length !== 45 && p.length !== 53) ||
        !p.subarray(11, 30).equals(model) || p.subarray(36, 40).some(flag => flag > 1)) {
      this.clear();
      this.airAt = -Infinity;
      return;
    }
    if (ip !== this.source || now - this.airAt >= airTimeout) {
      this.clear();
      if (ip !== this.source && now - this.airAt < airTimeout) this.conflictUntil = now + airTimeout;
      this.source = ip;
    }
    this.airAt = now;
  }

  clear(): void {
    if (this.active) this.controls.reset();
    this.active = false;
    this.frameAt = -Infinity;
  }

  fresh(now: number): boolean {
    if (now < this.conflictUntil || now - this.airAt >= airTimeout || now - this.frameAt >= frameTimeout) this.clear();
    return this.active;
  }

  receive(p: Buffer, ip: string, now: number, air: Air): void {
    this.fresh(now);
    if (!air.a9Fresh || ip !== this.source || now < this.conflictUntil ||
        now - this.airAt >= airTimeout || now < this.airAt || now - this.frameAt < 30) return;
    const values = decodeA9NetworkEQ(p);
    if (!values) return;
    // A single delayed datagram, including one at a USB handoff, cannot drive visuals.
    const confirmed = this.frameAt !== -Infinity;
    this.frameAt = now;
    if (!confirmed) return;
    this.active = true;
    this.controls.receive(values, air);
  }
}
