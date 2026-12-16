import type { LightingNetwork } from "./lighting-controller";

// A preference for this Mac's own interface only. Never infer a remote
// receiver, change a Windows allowlist or arm visual output from the MAC.
function usable(networks: LightingNetwork[]): LightingNetwork[] {
  return networks.filter(n => {
    const mac = n.mac.toLowerCase();
    return /^[0-9a-f][02468ace](:[0-9a-f]{2}){5}$/.test(mac)
      && mac !== "00:00:00:00:00:00"
      && !networks.some(other => other !== n &&
        (other.mac.toLowerCase() === mac || other.address === n.address));
  });
}

export function boothNetworks(networks: LightingNetwork[], saved: unknown): LightingNetwork[] {
  if (saved === "") return networks;
  const matches = usable(networks).filter(n => n.mac.toLowerCase() === saved);
  if (matches.length !== 1) {
    throw new Error("The saved booth adapter is missing or ambiguous. Turn off Music connectors and check Connection and saved levels.");
  }
  return matches;
}

export function adapterChoices(networks: LightingNetwork[], saved: string) {
  const choices = usable(networks).map(n => ({ value: n.mac.toLowerCase(), label: n.name + " · " + n.address }));
  const unavailable = saved !== "" && !choices.some(c => c.value === saved);
  return { choices, selected: unavailable ? "unavailable" : saved };
}
