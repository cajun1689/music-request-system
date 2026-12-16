import { randomBytes } from "crypto";
import * as dgram from "dgram";
import { lightingNetworks, type LightingNetwork } from "./lighting-controller";
import { visualDestination } from "./visuals-profile";
import { encodeVisualDJ, VISUALS_PORT } from "./visuals-sender";

export interface SoundcheckRoute { source: string; destination: string }

// Only a locally packaged rehearsal can supply this fixed pair. The renderer
// can request a check, but cannot choose the interface, target, port or packet.
export function checkRoute(route: SoundcheckRoute, networks: LightingNetwork[] = lightingNetworks()): void {
  const {source, destination} = route;
  const network = networks.find(n => n.address === source);
  if (!source || !destination || source === destination || source !== visualDestination(source)
    || destination !== visualDestination(destination) || !network || destination === network.broadcast)
    throw new Error("Check the booth network and the rehearsal addresses.");
  const mask = network.netmask.split(".").map(Number);
  const local = source.split(".").map(Number);
  const remote = destination.split(".").map(Number);
  const base = local.map((octet, i) => octet & mask[i]);
  if (!/^1+0{2,}$/.test(mask.map(v => v.toString(2).padStart(8,"0")).join(""))
    || base.join(".") === destination || remote.some((v,i) => (v & mask[i]) !== base[i]))
    throw new Error("The visuals PC must be on this Mac's booth subnet.");
}

// An idle receiver learns the counter first. The second packet advances once.
// No heartbeat, mixer input, lighting commands or retries.
export async function checkScene(route: SoundcheckRoute, idle: () => boolean,
  networks = lightingNetworks, open = () => dgram.createSocket("udp4")): Promise<void> {
  const verify = () => {
    if (!idle()) throw new Error("Keep Music connectors and live output off during soundcheck.");
    checkRoute(route, networks());
  };
  verify();
  const socket = open();
  const id = randomBytes(12).toString("hex");
  const neutral = { fx: 0, depth: 0, effect: -1, low: -1, mid: -1, high: -1, cross: -1 };
  let ended = false;
  let next: ReturnType<typeof setTimeout> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const send = (track: 0 | 1) => {
        if (ended) return;
        try {
          verify();
          const frame = encodeVisualDJ(id, track + 1, track, 126, neutral);
          socket.send(frame, VISUALS_PORT, route.destination, err => {
            if (ended) return;
            if (err) reject(err);
            else if (track === 1) resolve();
            else next = setTimeout(() => send(1), 1000);
          });
        } catch (err) { reject(err); }
      };
      timeout = setTimeout(() => reject(new Error("Scene test timed out.")), 3500);
      socket.once("error", reject);
      socket.bind(0, route.source, () => send(0));
    });
  } finally {
    ended = true;
    clearTimeout(timeout);
    clearTimeout(next);
    try { socket.close(); } catch {}
  }
}
