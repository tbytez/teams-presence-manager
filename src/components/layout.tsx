import * as React from "react";
import { CircleAlert, TriangleAlert } from "lucide-react";
import { cn, dayNames } from "../lib/utils";
import { Switch } from "./ui/switch";

export function Page({ title, intro, actions, children }: { title: string; intro: string; actions?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[1080px] px-6 pb-28 pt-8 wide:px-9">
      <header className="mb-7 flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div className="max-w-[60ch]">
          <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight">{title}</h1>
          <p className="mt-1.5 text-base text-ink-soft">{intro}</p>
        </div>
        {actions}
      </header>
      {children}
    </div>
  );
}

export function Section({ title, note, actions, children, className }: { title: string; note?: string; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={className}>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{title}</h2>
          {note && <p className="mt-0.5 max-w-[70ch] text-sm text-ink-faint">{note}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

/** A group of rows separated by hairlines on one surface. */
export const Panel = React.forwardRef<HTMLDivElement, { children: React.ReactNode; className?: string }>(({ children, className }, ref) => (
  <div ref={ref} className={cn("divide-y divide-line rounded-lg bg-surface", className)}>{children}</div>
));
Panel.displayName = "Panel";

/** A tick that draws itself, for the moment something succeeds. */
export function DrawnCheck({ className }: { className?: string }) {
  return <svg viewBox="0 0 24 24" aria-hidden className={cn("fill-none stroke-current [stroke-linecap:round] [stroke-linejoin:round] [stroke-width:2.6]", className)}><path pathLength={1} d="M4.5 12.5 9.5 17.5 19.5 6.5" className="draw" /></svg>;
}

export function SettingRow({ title, note, children, stacked }: { title: string; note?: React.ReactNode; children: React.ReactNode; stacked?: boolean }) {
  return (
    <div className={cn("flex gap-x-6 gap-y-3 px-5 py-4", stacked ? "flex-col" : "items-center justify-between")}>
      <div className="min-w-0">
        <div className="font-medium">{title}</div>
        {note && <div className="mt-0.5 max-w-[62ch] text-xs text-ink-faint">{note}</div>}
      </div>
      {children}
    </div>
  );
}

export function SwitchRow({ title, note, checked, onChange }: { title: string; note?: React.ReactNode; checked: boolean; onChange: (checked: boolean) => void }) {
  return <SettingRow title={title} note={note}><Switch aria-label={title} checked={checked} onCheckedChange={onChange} /></SettingRow>;
}

export function Notice({ tone, children, className }: { tone: "error" | "warning"; children: React.ReactNode; className?: string }) {
  const Icon = tone === "error" ? CircleAlert : TriangleAlert;
  return (
    <div role={tone === "error" ? "alert" : "status"} className={cn("flex items-start gap-3 rounded-lg px-4 py-3 text-sm", tone === "error" ? "bg-busy/[.12] text-busy-ink" : "bg-away/[.16] text-away-ink", className)}>
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Choice({ selected, children, className, ...props }: { selected?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={cn(
        "inline-flex h-9 items-center justify-center gap-2 whitespace-nowrap rounded-md border px-3 text-sm font-medium transition-[color,background-color,border-color,transform] duration-150 active:scale-[.95] disabled:pointer-events-none disabled:opacity-50",
        selected ? "border-accent bg-accent/10 text-accent-ink" : "border-line bg-surface text-ink-soft hover:border-ink-faint/60 hover:text-ink",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

export function DayPicker({ days, onChange }: { days: string[]; onChange: (days: string[]) => void }) {
  return (
    <div role="group" aria-label="Days" className="grid grid-cols-7 gap-1.5">
      {Object.entries(dayNames).map(([day, name]) => (
        <Choice key={day} selected={days.includes(day)} aria-label={name} className="px-0" onClick={() => onChange(days.includes(day) ? days.filter((d) => d !== day) : [...days, day])}>
          {name.slice(0, 2)}
        </Choice>
      ))}
    </div>
  );
}

/** Read-only week at a glance: active days solid, the rest faint. */
export function DayStrip({ days, muted }: { days: string[]; muted?: boolean }) {
  return (
    <span aria-hidden className="type-narrow flex gap-[3px] text-2xs font-semibold">
      {Object.entries(dayNames).map(([day, name]) => (
        <span key={day} className={cn("grid size-[18px] place-items-center rounded-[4px]", !days.includes(day) ? "text-ink-faint/60" : muted ? "bg-ink/[.06] text-ink-faint" : "bg-ink/[.13] text-ink")}>{name[0]}</span>
      ))}
    </span>
  );
}
