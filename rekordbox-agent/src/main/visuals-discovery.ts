import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { VisualLease } from "./lighting-controller";
import { validVisualAddress, VISUALS_PORT } from "./visuals-sender";

const run = promisify(execFile);
type Lookup = (address: string) => string | Promise<string>;

export function normalizeMac(input: unknown): string {
  if (typeof input === "string") {
    const value = input.trim().toLowerCase();
    if (!value) return "";
    if (/^(?:[0-9a-f]{12}|(?:[0-9a-f]{2}:){5}[0-9a-f]{2}|(?:[0-9a-f]{2}-){5}[0-9a-f]{2})$/.test(value)) {
      const hex = value.replace(/[:-]/g, "");
      if (!(parseInt(hex.slice(0, 2), 16) & 1) && hex !== "000000000000" && hex !== "020000000000") {
        return hex.match(/../g)!.join(":");
      }
    }
  }
  throw new Error("Enter the visuals PC’s wired unicast MAC address or leave it blank to disable discovery.");
}

/** Check the entire datagram before permitting a lookup or an optional reply. */
export function parseBoothBeacon(data: Buffer, source: string, port: number, lease: VisualLease, expectedMac: string): boolean {
  if (port !== VISUALS_PORT || !Buffer.isBuffer(data) || typeof source !== "string" || source.length > 15) return false;
  try {
    const expected = normalizeMac(expectedMac);
    return !!expected && validVisualAddress(source, lease)
      && data.equals(Buffer.from(`FNMVIS1|${source}|${expected}`, "ascii"));
  } catch { return false; }
}

// Only the numeric, already validated sender is looked up. Never enumerate
// other hosts, issue ARP requests or consult a different adapter's entry.
async function cachedNeighbors(address: string, iface: string): Promise<string> {
  const { stdout } = await run("/usr/sbin/arp", ["-n", "-i", iface, address], {
    encoding: "utf8", timeout: 1000, maxBuffer: 16384,
  });
  return stdout;
}

function matchesNeighbor(output: string, source: string, iface: string, expected: string): boolean {
  if (typeof output !== "string" || output.length > 16384 || !iface) return false;
  let matched = false;
  for (const row of output.split(/\r?\n/)) {
    // BSD/macOS and Linux net-tools in BSD mode. macOS can omit leading zeroes.
    const entry = /^\S+\s+\((\S+)\)\s+at\s+(\S+)\s+(?:\[ether\]\s+)?on\s+(\S+)(?:\s+(?:ifscope|permanent|\[ethernet\]))*$/.exec(row.trim())
      ?? /^(\S+)\s+ether\s+(\S+)\s+C[MPT]*\s+(\S+)$/.exec(row.trim());
    if (!entry || entry[1] !== source || entry[3] !== iface) continue;
    if (!/^(?:[0-9a-f]{1,2}:){5}[0-9a-f]{1,2}$/i.test(entry[2])) return false;
    const actual = entry[2].split(":").map(part => part.padStart(2, "0")).join(":").toLowerCase();
    if (actual !== expected) return false;
    matched = true;
  }
  return matched;
}

/** A cache match is a local consistency check, not cryptographic authentication. */
export async function verifyBoothBeacon(data: Buffer, source: string, port: number,
  lease: VisualLease, expectedMac: string, lookup?: Lookup): Promise<boolean> {
  if (!parseBoothBeacon(data, source, port, lease, expectedMac)) return false;
  const iface = lease.network.name;
  if (!iface) return false;
  try {
    const output = await (lookup ? lookup(source) : cachedNeighbors(source, iface));
    return iface === lease.network.name && matchesNeighbor(output, source, iface, normalizeMac(expectedMac));
  } catch { return false; }
}
