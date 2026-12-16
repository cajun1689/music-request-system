import type { LightingNetwork } from "./lighting-controller";

const MASKED_MAC = "02:00:00:00:00:00";

// A preference for this Mac's own interface only. Never infer a remote
// receiver, change a Windows allowlist or arm visual output from the MAC.
function usable(networks: LightingNetwork[]) {
  return networks.flatMap(network => {
    const { name, address } = network;
    const mac = network.mac.toLowerCase();
    if (networks.filter(n => n.address === address).length !== 1) return [];
    const label = name + " · " + address;
    if (mac === MASKED_MAC) {
      // macOS can redact every adapter to the same value. An explicit
      // interface choice is valid only while its name resolves unambiguously.
      if (!/^en[0-9]+$/.test(name) || networks.filter(n => n.name === name).length !== 1) return [];
      return [{ network, value: "if:" + name, label: label + " · interface only" }];
    }
    if (!/^[0-9a-f][02468ace](:[0-9a-f]{2}){5}$/.test(mac)
        || mac === "00:00:00:00:00:00"
        || networks.filter(n => n.mac.toLowerCase() === mac).length !== 1) return [];
    return [{ network, value: mac, label }];
  });
}

export function boothNetworks(networks: LightingNetwork[], saved: unknown): LightingNetwork[] {
  if (saved === "") return networks;
  const matches = usable(networks).filter(n => n.value === saved);
  if (matches.length !== 1) {
    throw new Error("The saved booth adapter is missing or ambiguous. Turn off Music connectors and check Connection and saved levels.");
  }
  return [matches[0].network];
}

export function adapterChoices(networks: LightingNetwork[], saved: string) {
  const choices = usable(networks).map(({ value, label }) => ({ value, label }));
  const unavailable = saved !== "" && !choices.some(c => c.value === saved);
  return { choices, selected: unavailable ? "unavailable" : saved };
}
