const MAGIC = Buffer.from("Qspt1WmJOL");
const PLAYER_CHANNELS: Record<number, number> = { 1: 2, 2: 3 };
const MIX_FRESH_MS = 1000;

export interface LightingDeck {
  player: number;
  identity: string | null;
  playing: boolean;
  reportedOnAir: boolean;
  master: boolean;
  mixerChannel: number | null;
  onAir: boolean;
  updatedAt: number;
}

export function parseCDJStatus(packet: Buffer): Omit<LightingDeck, "mixerChannel" | "onAir" | "updatedAt"> | null {
  if (packet.length < 148 || !packet.subarray(0, 10).equals(MAGIC) || packet[10] !== 10) return null;
  const player = packet[33];
  if (player < 1 || player > 6) return null;
  const source = packet[40], slot = packet[41], type = packet[42], track = packet.readUInt32BE(44);
  const valid = [1, 2, 3, 4, 7, 9, 14].includes(slot) && [1, 2, 5, 6].includes(type) && track !== 0;
  return { player, identity: valid ? `${source}:${slot}:${type}:${track}` : null,
    playing: [3, 4].includes(packet[123]) && (packet.length < 212 || Boolean(packet[137] & 64)),
    reportedOnAir: Boolean(packet[137] & 8), master: Boolean(packet[137] & 32) };
}

export function parseA9Channels(packet: Buffer): number[] | null {
  if (packet.length < 45 || !packet.subarray(0, 10).equals(MAGIC) || packet[10] !== 3
    || packet.subarray(11, 31).toString("ascii").replace(/\0.*$/, "") !== "DJM-A9") return null;
  return [1, 2, 3, 4].filter((channel) => packet[35 + channel] !== 0);
}

// The CDJ reports its track number separately from the rekordbox library ID.
// A number is only useful within the same source and media slot. Do not infer
// native playback from an unrecognized slot/type, a USB MIDI clock or a fader.
function mediaNumber(packet: Buffer): string | undefined {
  if (packet.length < 212 || !packet.subarray(11, 31).toString("ascii").startsWith("CDJ-")) return;
  const source = packet[40], slot = packet[41], type = packet[42], number = packet.readUInt16BE(0x32);
  if (!PLAYER_CHANNELS[source] || ![2, 3].includes(slot) || ![1, 2].includes(type) || !number || number === 65535) return;
  return `media:${source}:${slot}:${type}:${number}`;
}

export function parseDJBeat(packet: Buffer): { player: number; bpm: number } | null {
  if (packet.length < 96 || !packet.subarray(0, 10).equals(MAGIC) || packet[10] !== 40) return null;
  const model = packet.subarray(11, 31).toString("ascii");
  if (!/^(CDJ-|XDJ-)/.test(model) || packet[33] < 1 || packet[33] > 6) return null;
  const raw = packet.readUInt16BE(90), pitch = packet.readUInt32BE(84);
  const bpm = raw / 100 * pitch / 1048576;
  if (raw === 65535 || !Number.isFinite(bpm) || bpm < 30 || bpm > 300) return null;
  return { player: packet[33], bpm };
}

export function buildDJAnnouncement(address: string, mac: string, player: number): Buffer {
  if (player < 7 || player > 15) throw new Error("Lighting observer must use device 7–15");
  const bytes = mac.split(":").map((v) => Number.parseInt(v, 16));
  const ip = address.split(".").map(Number);
  if (bytes.length !== 6 || ip.length !== 4 || [...bytes, ...ip].some((v) => !Number.isInteger(v) || v < 0 || v > 255)) throw new Error("Invalid observer interface");
  const packet = Buffer.alloc(54);
  MAGIC.copy(packet); packet[10] = 6; packet.write("DJ Bridge Lights", 12, "ascii");
  Buffer.from([1, 2, 0, 54, player, 1]).copy(packet, 32);
  Buffer.from(bytes).copy(packet, 38); Buffer.from(ip).copy(packet, 44);
  packet[48] = 2; packet[52] = 1; packet[53] = 100;
  return packet;
}

/** No output is produced by this state machine. All timing uses monotonic milliseconds. */
export class LightingDJState {
  private channels: number[] = [];
  private channelsAt = -Infinity;
  private last = new Map<number, string | null>();
  private pending = new Map<number, { identity: string; since: number }>();
  private decks = new Map<number, LightingDeck>();
  private beats = new Map<number, { bpm: number; at: number }>();
  private media = new Map<number, { number: string; playingSince: number }>();
  private heard = new Map<number, string>();
  private soloSince = Infinity;
  private handoff?: { player: number; number: string; opened: number; playingSince?: number; id?: string };

  // Only arm the missing-ID path on a real transition from one audible
  // native player to the other. Both decks must have been observed before
  // the incoming strip opened. A restart with a fader up is not a transition.
  private observeMix(channels: number[], now: number): void {
    const [out] = this.channels, [solo] = channels;
    const fresh = now - this.channelsAt < MIX_FRESH_MS;
    if (!fresh || channels.some(c => c !== 2 && c !== 3) ||
        (this.handoff && !channels.includes(PLAYER_CHANNELS[this.handoff.player]))) this.handoff = undefined;
    const player = out === 2 ? 2 : 1;
    if (fresh && now - this.soloSince >= 1000 && (out === 2 || out === 3) &&
        channels.includes(PLAYER_CHANNELS[player]) && channels.every(c => c === 2 || c === 3)) {
      const from = this.decks.get(player === 2 ? 1 : 2), to = this.decks.get(player);
      const outgoing = from && this.media.get(from.player), number = this.media.get(player)?.number;
      if (from?.playing && outgoing && now - from.updatedAt < MIX_FRESH_MS && now - outgoing.playingSince >= 1000 &&
          to && now - to.updatedAt < MIX_FRESH_MS && number && number !== outgoing.number &&
          number !== this.heard.get(player) && (!to.identity || to.identity !== this.last.get(player))) {
        this.handoff = { player, number, opened: now, id: to.identity ?? undefined };
      }
    }
    if (channels.length !== 1) this.soloSince = Infinity;
    else if (!fresh || this.soloSince === Infinity || out !== solo) this.soloSince = now;
  }

  updateChannels(packet: Buffer, now: number): boolean {
    const channels = parseA9Channels(packet);
    if (!channels) return false;
    if ((packet.length === 45 || packet.length === 53) && !packet.subarray(36, 40).some(v => v > 1)) {
      this.observeMix(channels, now);
    } else {
      this.handoff = undefined;
      this.soloSince = Infinity;
    }
    // A pending track must be continuously audible. Silence or a missing
    // mixer heartbeat cannot count toward the two-second confirmation.
    for (const player of this.pending.keys()) {
      const channel = PLAYER_CHANNELS[player];
      if (channel && (now - this.channelsAt >= 3000 || !channels.includes(channel))) this.pending.delete(player);
    }
    this.channels = channels; this.channelsAt = now;
    return true;
  }

  updateDeck(packet: Buffer, now: number): LightingDeck | null {
    const parsed = parseCDJStatus(packet);
    if (!parsed) return null;
    const mixerChannel = PLAYER_CHANNELS[parsed.player] ?? null;
    const onAir = mixerChannel === null ? parsed.reportedOnAir
      : now - this.channelsAt < 3000 && this.channels.includes(mixerChannel);
    const deck = { ...parsed, mixerChannel, onAir, updatedAt: now };
    const priorDeck = this.decks.get(deck.player);
    if (priorDeck && now - priorDeck.updatedAt >= 3000) this.pending.delete(deck.player);
    this.decks.set(deck.player, deck);
    const number = mixerChannel === null ? undefined : mediaNumber(packet);
    if (number) {
      const prior = this.media.get(deck.player);
      const continuous = prior?.number === number && priorDeck?.playing && now - priorDeck.updatedAt < MIX_FRESH_MS;
      const playingSince = continuous ? prior.playingSince : now;
      this.media.set(deck.player, { number, playingSince });
      // Remember the audible baseline even if the first deck packet preceded
      // the first mixer packet. Reopening that fader is not a new song.
      if (deck.playing && onAir && now - this.channelsAt < MIX_FRESH_MS &&
          now - Math.max(playingSince, this.soloSince) >= 1000) this.heard.set(deck.player, number);
    } else this.media.delete(deck.player);
    const mix = this.handoff;
    if (mix && mix.player === deck.player) {
      if (mix.number !== number || !priorDeck || now - priorDeck.updatedAt >= MIX_FRESH_MS ||
          !onAir || !deck.playing || now - this.channelsAt >= MIX_FRESH_MS || now - mix.opened > 30000 ||
          (deck.identity !== null && (deck.identity === this.last.get(deck.player) ||
            (mix.id !== undefined && mix.id !== deck.identity)))) {
        this.handoff = undefined;
      } else {
        if (deck.identity !== null) mix.id = deck.identity;
        mix.playingSince ??= now;
        // The outgoing fader must actually leave the mix before a number
        // alone can trigger a scene. Two seconds of ongoing playback and
        // fresh A9 messages are required, even on an instant cut.
        if (now - mix.playingSince >= 2000 && now - this.soloSince >= 500) {
          this.handoff = undefined;
          this.pending.delete(deck.player);
          this.heard.set(deck.player, mix.number);
          const identity = mix.id ?? mix.number;
          this.last.set(deck.player, identity);
          return { ...deck, identity };
        }
      }
    }
    if (!this.last.has(deck.player)) {
      this.last.set(deck.player, deck.playing && deck.onAir ? deck.identity ?? number ?? null : null);
      if (number && deck.playing && deck.onAir) this.heard.set(deck.player, number);
      return null;
    }
    if (deck.identity === null) {
      // A playing CDJ can briefly report an unknown source or track ID.
      // Restart confirmation, but only rearm the same song for an empty deck.
      this.pending.delete(deck.player);
      if (!deck.playing && packet[40] === 0 && packet[41] === 0 && packet[42] === 0 && packet.readUInt32BE(44) === 0) {
        this.last.set(deck.player, null);
        this.heard.delete(deck.player);
      }
      return null;
    }
    // If a missing ID returns for the same numbered track, associate it
    // with the already emitted change rather than triggering twice.
    if (number && this.last.get(deck.player) === number) this.last.set(deck.player, deck.identity);
    if (!deck.playing || !deck.onAir || deck.identity === this.last.get(deck.player)) { this.pending.delete(deck.player); return null; }
    const previous = this.pending.get(deck.player);
    if (!previous || previous.identity !== deck.identity) { this.pending.set(deck.player, { identity: deck.identity, since: now }); return null; }
    if (now - previous.since < 2000) return null;
    this.last.set(deck.player, deck.identity); this.pending.delete(deck.player);
    if (number) this.heard.set(deck.player, number);
    if (this.handoff?.player === deck.player) this.handoff = undefined;
    return deck;
  }

  updateBeat(packet: Buffer, now: number): void {
    const beat = parseDJBeat(packet);
    if (beat) this.beats.set(beat.player, { bpm: beat.bpm, at: now });
  }

  tempo(now: number): number | null {
    if (now - this.channelsAt >= 3000) return null;
    const audible = [...this.decks.values()].filter((d) => now - d.updatedAt < 3000 && d.playing
      && d.mixerChannel !== null && this.channels.includes(d.mixerChannel));
    audible.sort((a, b) => Number(b.master) - Number(a.master) || a.player - b.player);
    for (const deck of audible) {
      const beat = this.beats.get(deck.player);
      if (beat && now - beat.at < 3000) return beat.bpm;
    }
    return null;
  }

  snapshot(now: number): { channels: number[]; a9Fresh: boolean; decks: LightingDeck[] } {
    return { channels: [...this.channels], a9Fresh: now - this.channelsAt < 3000,
      decks: [...this.decks.values()].map((d) => ({ ...d, onAir: now - this.channelsAt < 3000
        && now - d.updatedAt < 3000 && (d.mixerChannel === null ? d.reportedOnAir : this.channels.includes(d.mixerChannel)) })) };
  }
}
