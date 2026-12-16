import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFileSync } from "child_process";
import type { TrackInfo } from "./rekordbox-reader";

const library = path.join(os.homedir(), "Music", "djay", "djay Media Library.djayMediaLibrary");
export const djayNowPlaying = path.join(library, "NowPlaying.txt");
let lastCheck = -Infinity;
let running = false;
let otherSoftware = false;

export function djayRunning(): boolean {
  if (process.platform !== "darwin") return false;
  if (Date.now() - lastCheck < 5000) return running;
  lastCheck = Date.now();
  try {
    execFileSync("/usr/bin/pgrep", ["-x", "djay Pro"], { stdio: "ignore", timeout: 500 });
    running = true;
    try {
      execFileSync("/usr/bin/pgrep", ["-ix", "Serato DJ Pro|rekordbox"], { stdio: "ignore", timeout: 500 });
      otherSoftware = true;
    } catch { otherSoftware = false; }
  } catch { running = false; otherSoftware = false; }
  return running;
}

export function djayIsOnlyRunningSource(): boolean { return djayRunning() && !otherSoftware; }

export function parseNowPlaying(text: string, mtime: number): TrackInfo | null {
  const fields = new Map<string, string>();
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const m = /^(Title|Artist|Album):\s*(.*)$/.exec(line);
    if (m) fields.set(m[1], m[2].trim());
  }
  const title = fields.get("Title"), artist = fields.get("Artist");
  if (!title || artist === undefined || !Number.isFinite(mtime)) return null;
  return { title, artist, album: fields.get("Album"), playedAt: new Date(mtime).toISOString(), sourceName: "djay Pro" };
}

/** djay leaves this file in place after quitting. Baseline each new listening session. */
export class DjayReader {
  private stamp = "";
  private initialized = false;
  private lastSong = "";
  private current: TrackInfo | null = null;
  constructor(private file = djayNowPlaying) {}
  reset(): void { this.stamp = ""; this.initialized = false; this.lastSong = ""; this.current = null; }
  read(): TrackInfo | null {
    let stat: fs.Stats;
    try { stat = fs.statSync(this.file); }
    catch { this.stamp = ""; this.initialized = true; this.current = null; return null; }
    if (!stat.isFile() || !stat.size || stat.size > 65536) return null;
    const stamp = [stat.ino, stat.mtimeMs, stat.size].join(":");
    if (this.stamp === stamp) return this.current;
    let track: TrackInfo | null;
    try { track = parseNowPlaying(fs.readFileSync(this.file, "utf8"), stat.mtimeMs); }
    catch { return null; }
    if (!track) return null;
    this.stamp = stamp;
    const song = JSON.stringify([track.title, track.artist]);
    if (song === this.lastSong) return this.current;
    this.lastSong = song;
    this.current = this.initialized ? track : null;
    this.initialized = true;
    return this.current;
  }
}

export interface DjayHistoryTrack { title: string; artist: string; deck: number; started: number }

/** Decode only the three named fields and timestamp used from djay 6 history.
 * Unknown archive versions and deck encodings have no lighting effect. */
export function decodeDjayHistory(b: Buffer): DjayHistoryTrack | null {
  if (!b.subarray(0, 8).equals(Buffer.from([84,83,65,70,3,0,3,0]))) return null;
  const deckAt = b.indexOf(Buffer.from("\x08deckNumber\0"));
  const timeAt = b.indexOf(Buffer.from("\x08startTime\0"));
  if (deckAt < 1 || timeAt < 11 || !b.subarray(timeAt - 11, timeAt - 8).equals(Buffer.from([0x30, 0, 0]))) return null;
  const deck = b[deckAt - 1] - 0x2d + 1;
  const text = b.toString("utf8");
  const title = /\x08([^\x00-\x1f]+)\x00\x08title\x00/.exec(text)?.[1];
  const artist = /\x08([^\x00-\x1f]*)\x00\x08artist\x00/.exec(text)?.[1];
  const started = (b.readDoubleLE(timeAt - 8) + 978307200) * 1000;
  if (!title || artist === undefined || !Number.isFinite(started) || ![1, 2].includes(deck)) return null;
  return { title, artist, deck, started };
}

export function findDjayDeck(track: TrackInfo, filename = path.join(library, "MediaLibrary.db")): DjayHistoryTrack | null {
  let db;
  try {
    const Database = require("better-sqlite3-multiple-ciphers");
    db = new Database(filename, { readonly: true, fileMustExist: true, timeout: 100 });
    const rows = db.prepare("SELECT data FROM database2 WHERE collection='historySessionItems' ORDER BY rowid DESC LIMIT 12").all();
    const written = Date.parse(track.playedAt);
    const matches = rows.map((r: { data: Buffer }) => decodeDjayHistory(r.data))
      .filter((r: DjayHistoryTrack | null): r is DjayHistoryTrack => r !== null && r.title === track.title
        && r.artist === track.artist && r.started <= written + 30000 && written - r.started < 180000);
    const decks = new Set<number>(matches.map((r: DjayHistoryTrack) => r.deck));
    return decks.size === 1 ? matches[0] : null;
  } catch { return null; }
  finally { db?.close(); }
}

export class DjayOnAir {
  private seen = "";
  private pending: { track: TrackInfo; history: DjayHistoryTrack | null; since: number | null; lookup: number } | null = null;
  currentKey: string | null = null;
  private consumed = new Set<string>();
  constructor(private lookup: (t: TrackInfo) => DjayHistoryTrack | null = findDjayDeck, private armedAt = Date.now()) {}
  update(track: TrackInfo | null, now: number, channels: number[], a9Fresh: boolean): number | null {
    if (!track) { this.pending = null; this.currentKey = null; return null; }
    const key = JSON.stringify([track.title, track.artist, track.playedAt]);
    if (this.seen !== key) {
      this.seen = key;
      this.pending = { track, history: null, since: null, lookup: -Infinity };
    }
    const p = this.pending;
    if (!p || now - Date.parse(p.track.playedAt) > 90000) { this.pending = null; return null; }
    if (!p.history && now - p.lookup >= 2500) { p.lookup = now; p.history = this.lookup(p.track); }
    const h = p.history;
    if (!h || h.started < this.armedAt) return null;
    const event = JSON.stringify([h.deck, h.started, h.title, h.artist]);
    if (this.consumed.has(event)) { this.pending = null; return null; }
    if (!a9Fresh || !channels.includes(h.deck + 1)) { p.since = null; return null; }
    if (p.since === null) { p.since = now; return null; }
    if (now - p.since < 2000) return null;
    this.pending = null; this.currentKey = "djay:" + event;
    this.consumed.add(event);
    if (this.consumed.size > 128) this.consumed.delete(this.consumed.values().next().value!);
    return h.deck;
  }
}
