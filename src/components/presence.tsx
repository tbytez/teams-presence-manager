import { cn, PRESENCE_OPTIONS, presenceHue, presenceIndex, presenceKind, presencePair, type PresenceHue } from "../lib/utils";
import { Select } from "./ui/select";

export const HUE_FILL: Record<PresenceHue, string> = { available: "fill-available", busy: "fill-busy", away: "fill-away", offline: "fill-offline" };
/** Calendar tints. Spelled out in full because Tailwind only keeps class names it can read. */
export const HUE_BLOCK: Record<PresenceHue, string> = { available: "block-available", busy: "block-busy", away: "block-away", offline: "block-offline" };
export const HUE_BORDER: Record<PresenceHue, string> = { available: "border-available", busy: "border-busy", away: "border-away", offline: "border-offline" };
export const HUE_BG: Record<PresenceHue, string> = { available: "bg-available", busy: "bg-busy", away: "bg-away", offline: "bg-offline" };

/** The status badge Teams itself uses, so a state never relies on colour alone. */
export function PresenceGlyph({ availability, className, markClass = "stroke-surface" }: { availability?: string | null; className?: string; markClass?: string }) {
  const kind = presenceKind(availability);
  const mark = cn("fill-none [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:1.9]", markClass);
  if (kind === "offline" || kind === "unknown") {
    return (
      <svg viewBox="0 0 16 16" aria-hidden className={cn("size-4 shrink-0", className)}>
        <circle cx="8" cy="8" r="6.6" className="fill-none stroke-offline [stroke-width:1.8]" strokeDasharray={kind === "unknown" ? "2.6 2.6" : undefined} />
        {kind === "offline" && <path d="M5.9 5.9 10.1 10.1M10.1 5.9 5.9 10.1" className="fill-none stroke-offline [stroke-linecap:round] [stroke-width:1.6]" />}
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" aria-hidden className={cn("size-4 shrink-0", className)}>
      <circle cx="8" cy="8" r="7.5" className={HUE_FILL[presenceHue(availability)]} />
      {kind === "available" && <path d="M4.8 8.3 7.1 10.5 11.3 5.9" pathLength={1} className={mark} />}
      {kind === "dnd" && <path d="M4.9 8H11.1" pathLength={1} className={mark} />}
      {(kind === "away" || kind === "brb") && <path d="M7.7 4.4V8.4L10.4 10" pathLength={1} className={mark} />}
    </svg>
  );
}

const OPTIONS = PRESENCE_OPTIONS.map((option, index) => ({ value: String(index), label: option.label, icon: <PresenceGlyph availability={option.availability} /> }));

export function PresenceSelect({ availability, activity, onChange, className, ...props }: { availability: string; activity: string; onChange: (pair: { availability: string; activity: string }) => void; className?: string; "aria-label"?: string }) {
  return (
    <Select
      value={String(presenceIndex(availability, activity))}
      options={OPTIONS}
      onChange={(value) => { const pair = presencePair(value); onChange({ availability: pair.availability, activity: pair.activity }); }}
      className={className}
      {...props}
    />
  );
}
