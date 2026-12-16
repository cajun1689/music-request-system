import { privateIPv4 } from "./lighting-protocol";

// Only the address is a preference. Starting the sender always requires a
// separate, explicit action and a current lighting lease on the same subnet.
export function visualDestination(value: unknown): string {
  if (typeof value === "string") {
    const address = value.trim();
    if (!address || (privateIPv4(address) && !/\.(0|255)$/.test(address))) return address;
  }
  throw new Error("Use the wired private IPv4 address of the Windows visuals PC.");
}
