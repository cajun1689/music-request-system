import type { EventRecord } from "../types";

const tips = [
  [1, "We’ll probably play your song."],
  [5, "We’ll definitely play your song."],
  [20, "Your song is next."],
  [50, "We’ll cut the current track and play your song now."],
] as const;

function dollars(cents: number) {
  return "$" + (cents / 100).toFixed(cents % 100 ? 2 : 0);
}

export function GaslightTips({ ladder, amount, onSelect, disabled }: {
  ladder: EventRecord["tipLadder"];
  amount: string;
  onSelect: (value: string) => void;
  disabled: boolean;
}) {
  if (ladder) {
    return (
      <div aria-live="polite">
        <h3 className="font-semibold text-indigo-200">{ladder.name} tip ladder</h3>
        {ladder.minimumCents > 50000 ? (
          <p className="mt-1 text-sm">The ladder has reached the $500 limit. Song requests are closed until 4 a.m. Casper time. Please don’t send a tip.</p>
        ) : (
          <>
            <div className="my-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm">Minimum now <strong className="ml-1 text-xl tabular-nums text-white">{dollars(ladder.minimumCents)}</strong></p>
              <button
                type="button"
                disabled={disabled}
                className="min-h-11 rounded-lg bg-indigo-200 px-4 text-sm font-semibold text-indigo-950 hover:bg-white disabled:opacity-60"
                onClick={() => onSelect(String(ladder.minimumCents / 100))}
              >
                Use {dollars(ladder.minimumCents)}
              </button>
            </div>
            <p className="text-sm leading-5 text-indigo-50">
              Every song request needs a tip until 4 a.m. Casper time. We start at $1.
              Each new request must tip at least $1 more than tonight’s highest verified tip.
            </p>
            <p className="mt-2 text-sm text-indigo-100">
              Once we receive your request, your amount is locked in. We’ll review your song after we verify your payment.
              The usual play estimates are off tonight.
            </p>
          </>
        )}
      </div>
    );
  }

  return (
    <fieldset disabled={disabled}>
      <legend className="font-semibold text-indigo-200">Gaslight tip estimates</legend>
      <p className="mt-1 text-sm text-indigo-50">Tips are optional. Choose an amount or enter your own.</p>
      <div className="my-3 grid gap-2">
        {tips.map(([value, promise]) => {
          const selected = Number(amount) === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={selected}
              onClick={() => onSelect(String(value))}
              className={`flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2 text-left text-sm leading-5 transition-colors disabled:opacity-60 ${
                selected
                  ? "border-indigo-200 bg-indigo-200 text-indigo-950"
                  : "border-indigo-300/25 bg-slate-950/40 text-slate-100 hover:border-indigo-200"
              }`}
            >
              <span className="w-10 shrink-0 text-lg font-bold tabular-nums">${value}</span>
              <span>{promise}</span>
              {selected && <span aria-hidden="true" className="ml-auto font-bold">✓</span>}
            </button>
          );
        })}
      </div>
      <p className="border-l-2 border-amber-300 pl-3 text-sm text-amber-100">
        These estimates apply only after we <strong>receive your song request</strong> and <strong>verify your tip</strong>.
        A payment alone won’t put your song in the queue.
      </p>
    </fieldset>
  );
}

export function VenmoInstructions({ handle }: { handle: string }) {
  return (
    <div className="mt-3 text-sm leading-5 text-indigo-50">
      <h4 className="font-semibold text-white">How to finish your Venmo tip</h4>
      <ol className="mt-1.5 list-decimal space-y-1.5 pl-5 marker:font-semibold marker:text-indigo-200">
        <li>Enter your song and artist, choose a tip, then tap <strong>Open Venmo</strong> below. This sends us your request. You still need to pay.</li>
        <li>In Venmo, check <strong className="break-all">@{handle.replace(/^@/, "")}</strong> and the amount. Keep the song and artist in the note so we can match your tip.</li>
        <li>Tap <strong>Pay</strong>, confirm, and check that Venmo shows the payment went through. If you’re unsure, check your Venmo activity before paying again.</li>
      </ol>
    </div>
  );
}
