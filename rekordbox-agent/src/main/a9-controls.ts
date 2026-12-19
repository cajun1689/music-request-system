/** Gaslight's DJM-A9. These are read-only snapshots, never MIDI output. */
export interface A9Controls {
  fx: number;
  depth: number;
  effect: number;
  low: number;
  mid: number;
  high: number;
  cross: number;
}

const IDLE: A9Controls = { fx: 0, depth: 0, effect: -1, low: -1, mid: -1, high: -1, cross: -1 };

// DJM-A9 MIDI Message List, R25. The selected control NUMBER is the effect ID.
// The old selection emits value 0, and the new one emits value 127.
const EFFECTS = new Set([
  0x2a, 0x37, 0x33, 0x2b, 0x3e, 0x36, 0x32,
  0x39, 0x3b, 0x3a, 0x35, 0x2e, 0x2f, 0x3d,
]);
type Air = { channels: number[]; a9Fresh: boolean };
type Band = "low" | "mid" | "high";
const channel = () => ({ low: -1, mid: -1, high: -1, fader: -1, assign: -1 });

export class A9Input {
  private target = 0;
  private enabled = false;
  private depth = 0;
  private effect = -1;
  private cross = -1;
  private left = channel();
  private right = channel();
  private last: A9Controls = IDLE;

  constructor(private notify?: (value: A9Controls) => void) {}

  // Read the last trusted USB fader positions without changing the FX mix.
  fader(channel: 2 | 3): number | null {
    const value = channel === 2 ? this.left.fader : this.right.fader;
    return value < 0 ? null : value;
  }

  /** Each complete MIDI message is [status, control/note, value]. */
  receive(messages: unknown, air: Air): void {
    if (!this.notify || !Array.isArray(messages) || messages.length > 128) return;
    for (const message of messages) {
      if (!Array.isArray(message) || message.length !== 3) continue;
      const [status, control, value] = message;
      if (!Number.isInteger(status) || status < 0 || status > 255 ||
          !Number.isInteger(control) || control < 0 || control > 127 ||
          !Number.isInteger(value) || value < 0 || value > 127) continue;

      // R26 channel selectors send Note On, not CC. Remember the physical
      // selection across key release. Never assume the startup target.
      if ((status & 0xf0) === 0x90 && control >= 1 && control <= 8 && value === 127) this.target = control;
      if ((status & 0xf0) !== 0xb0) continue;
      switch (control) {
        // C3/C4/C5 (Pioneer chart pp. 3-4). No trim, mic or booth EQ.
        case 0x07: this.left.high = value; break;
        case 0x08: this.left.mid = value; break;
        case 0x09: this.left.low = value; break;
        case 0x0e: this.right.high = value; break;
        case 0x0f: this.right.mid = value; break;
        case 0x15: this.right.low = value; break;
        case 0x0b: this.cross = value; break;
        // CH2 C8 is ambiguous on the published chart. A Note 18 could be
        // CH3 CUE B. Trust CC18 only after a continuous value is observed.
        case 0x12:
          if (this.left.fader !== -1 || (value > 0 && value < 127)) this.left.fader = value;
          break;
        case 0x13: this.right.fader = value; break;
        case 0x42: this.left.assign = value; break;
        case 0x43: this.right.assign = value; break;
        case 0x72: // R29 ON/OFF, also R18 X-PAD touch on the published chart.
          if (value === 0 || value === 127) this.enabled = value === 127;
          break;
        case 0x5b: this.depth = value; break;
        default:
          if (EFFECTS.has(control)) {
            if (value === 127) this.effect = control;
            if (value === 0 && this.effect === control) this.effect = -1;
          }
      }
    }
    this.refresh(air);
  }

  /** Only the network's fresh DJM-A9 on-air report can admit an input.
   * Fader values estimate the blend, never create an on-air channel. */
  private weight(ch: typeof this.left, active: boolean): number {
    if (!active) return 0;
    const level = ch.fader < 0 ? 1 : ch.fader / 127;
    if (this.cross >= 0 && ch.assign === 0) return level * (1 - this.cross / 127);
    if (this.cross >= 0 && ch.assign === 127) return level * this.cross / 127;
    return level;
  }

  /** Recheck the current mix even when the DJ hasn't moved a control. */
  refresh({ channels, a9Fresh }: Air, resync = false): void {
    if (!this.notify) return;
    const l = this.weight(this.left, a9Fresh && channels.includes(2));
    const r = this.weight(this.right, a9Fresh && channels.includes(3));
    const band = (key: Band): number => {
      if (l === 0) return r === 0 ? -1 : this.right[key];
      if (r === 0) return this.left[key];
      const left = this.left[key], right = this.right[key];
      if (left < 0 && right < 0) return -1;
      // Until a knob has been moved, assume center only for its share of
      // a two-deck blend. If neither value is known, report unknown.
      return Math.round(((left < 0 ? 64 : left) * l + (right < 0 ? 64 : right) * r) / (l + r));
    };
    // MST follows either mapped deck. Mic, CF groups, other inputs and
    // unknown targets never produce an FX overlay.
    const onAir = (this.target === 8 && l + r > 0) || (this.target === 2 && l > 0) || (this.target === 3 && r > 0);
    this.send({
      fx: this.enabled && onAir && this.depth > 0 ? 1 : 0,
      depth: this.depth,
      effect: this.effect,
      low: band("low"), mid: band("mid"), high: band("high"),
      cross: l + r > 0 ? this.cross : -1,
    }, resync);
  }

  reset(): void {
    this.target = 0; this.enabled = false; this.depth = 0;
    this.effect = this.cross = -1;
    this.left = channel(); this.right = channel();
    this.send(IDLE);
  }

  private send(next: A9Controls, resync = false): void {
    const prev = this.last;
    if (!resync && prev.fx === next.fx && prev.depth === next.depth && prev.effect === next.effect &&
        prev.low === next.low && prev.mid === next.mid && prev.high === next.high && prev.cross === next.cross) return;
    this.last = next;
    try { this.notify?.({ ...next }); } catch { /* Never disrupt tempo, song detection or cleanup. */ }
  }
}
