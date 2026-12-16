import { randomBytes } from "crypto";
import type { VisualLease } from "./lighting-controller";
import { parseBoothBeacon, verifyBoothBeacon } from "./visuals-discovery";
import { validVisualAddress, VISUALS_PORT } from "./visuals-sender";

export interface RouteOptions {
  now: () => number;
  lease: () => VisualLease | null;
  send: (packet: Buffer, address: string) => void;
  verified: (ip: string) => void;
  lookup?: (address: string) => string | Promise<string>;
}

// Only during an armed, owned visual session. A beacon is a hint, not
// permission to send DJ data. Require a fresh round trip and the local
// neighbor table on the selected interface before using or caching an IP.
export class BoothRoute {
  private pending: { nonce: string; ip: string; since: number } | null = null;
  private previous = -Infinity;
  private checking = false;
  private closed = false;
  private verifiedAt = -Infinity;
  private target = "";
  private readonly generation: number;
  private readonly scope: string;
  constructor(private mac: string, private hint: string, lease: VisualLease, private opt: RouteOptions) {
    this.generation = lease.generation;
    this.scope = this.key(lease);
  }
  private key(l: VisualLease) {
    return [l.consoleAddress, l.network.name, l.network.address, l.network.netmask].join("|");
  }
  private current() {
    const l = this.opt.lease();
    return !this.closed && l && l.generation === this.generation && this.key(l) === this.scope ? l : null;
  }
  close() { this.closed = true; this.pending = null; this.target = ""; }
  address(): string {
    return this.current() && this.opt.now() - this.verifiedAt < 6500 ? this.target : "";
  }
  private ask(ip: string) {
    const lease = this.current(), now = this.opt.now();
    if (!lease || !validVisualAddress(ip, lease) || this.checking || now - this.previous < 900) return;
    if (this.address() && this.target !== ip && now - this.verifiedAt < 3000) return;
    const nonce = randomBytes(12).toString("hex");
    this.previous = now;
    this.pending = { nonce, ip, since: now };
    this.opt.send(Buffer.from("FNMVISQ|" + nonce, "ascii"), ip);
  }
  tick() {
    // Also refresh by unicast for networks that suppress broadcasts. An
    // unanswered probe to an old address carries no controls or user data.
    if (this.hint && this.opt.now() - this.previous >= 2300) this.ask(this.hint);
  }
  async receive(data: Buffer, ip: string, port: number) {
    const l = this.current();
    if (!l || port !== VISUALS_PORT || data.length > 80) return;
    if (parseBoothBeacon(data, ip, port, l, this.mac)) { this.ask(ip); return; }
    const request = this.pending;
    if (!request || this.checking || request.ip !== ip || this.opt.now() - request.since > 2200) return;
    const prefix = data.subarray(0, -25);
    if (!data.subarray(-25).equals(Buffer.from("|" + request.nonce)) ||
        !parseBoothBeacon(prefix, ip, port, l, this.mac)) return;
    this.pending = null;
    this.checking = true;
    try {
      if (!await verifyBoothBeacon(prefix, ip, port, l, this.mac, this.opt.lookup) ||
          !this.current() || this.opt.now() - request.since > 3000) return;
      const changed = this.address() !== ip;
      this.verifiedAt = this.opt.now();
      this.target = this.hint = ip;
      if (changed) this.opt.verified(ip);
    } finally { this.checking = false; }
  }
}
