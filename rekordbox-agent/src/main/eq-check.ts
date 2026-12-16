import { spawn, ChildProcess } from "child_process";
import { createInterface } from "readline";

interface CheckStatus {
  running: boolean;
  connected: boolean;
  values: number[];
  detail: string;
}
interface Options {
  helperPath: string;
  busy: () => boolean;
  onStatus: (value: CheckStatus) => void;
  launch?: (path: string, args: string[]) => ChildProcess;
}

const cc = [9, 8, 7, 21, 15, 14];
const unknown = () => cc.map(() => -1);

// Dedicated input only. It never borrows the MA lease or opens the clock relay.
export class EQCheck {
  private child?: ChildProcess;
  private expiry?: NodeJS.Timeout;
  private frame?: NodeJS.Timeout;
  private state: CheckStatus = { running:false, connected:false, values:unknown(), detail:"Check both channels over USB with the faders down." };
  constructor(private readonly opts: Options) {}
  getStatus(): CheckStatus { return { ...this.state, values:[...this.state.values] }; }
  private emit(): CheckStatus {
    const copy = this.getStatus();
    this.opts.onStatus(copy);
    return copy;
  }
  start(): CheckStatus {
    if (this.opts.busy()) throw new Error("USB check is available with Music connectors off.");
    if (this.child) return this.getStatus();
    const child = this.child = this.opts.launch
      ? this.opts.launch(this.opts.helperPath, ["--eq-check"])
      : spawn(this.opts.helperPath, ["--eq-check"], { stdio:["ignore", "pipe", "ignore"] });
    this.state = { running:true, connected:false, values:unknown(), detail:"Checking for a DJM-A9…" };
    const fail = () => { if (this.child === child) this.stop("USB input closed. Check your mixer and try again."); };
    child.once("error", fail);
    child.once("exit", fail);
    if (!child.stdout) return this.stop("USB input unavailable.");
    const lines = createInterface({ input: child.stdout });
    lines.on("error", fail);
    lines.on("line", line => {
      if (this.child !== child || line.length > 8192) return;
      if (this.opts.busy()) { this.stop(); return; }
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message?.type === "error") { this.stop("Unable to open MIDI. Check Audio MIDI Setup."); return; }
      if (message?.type === "usb") {
        const connected = message.connected === true && message.sources === 1;
        if (!connected || message.changed) this.state.values = unknown();
        this.state.connected = connected;
        this.state.detail = connected ? "DJM-A9 connected." : message.sources > 1
          ? "Multiple A9 inputs detected. Use one mixer." : "Waiting for DJM-A9. Connect USB and enable MIDI.";
        this.emit();
        return;
      }
      if (!this.state.connected || message?.type !== "a9" || !Array.isArray(message.messages)) return;
      for (const row of message.messages) {
        if (!Array.isArray(row) || row.length !== 3 || !row.every(Number.isInteger)) continue;
        const [status, control, value] = row;
        const index = cc.indexOf(control);
        if (index < 0 || status < 176 || status > 191 || value < 0 || value > 127) continue;
        this.state.values[index] = value;
        if (!this.frame) this.frame = setTimeout(() => {
          this.frame = undefined;
          if (this.child === child) this.emit();
        }, 50);
      }
    });
    this.expiry = setTimeout(() => this.stop("Two-minute check complete. Run again as needed."), 120000);
    this.expiry.unref();
    return this.emit();
  }
  stop(detail = "Check both channels over USB with the faders down."): CheckStatus {
    const child = this.child;
    if (!child) return this.getStatus();
    this.child = undefined;
    clearTimeout(this.frame); clearTimeout(this.expiry); this.frame = this.expiry = undefined;
    if (child.exitCode == null && !child.killed) child.kill();
    this.state = {running:false, connected:false, values:unknown(), detail};
    return this.emit();
  }
}
