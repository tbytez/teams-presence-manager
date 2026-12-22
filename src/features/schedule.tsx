import * as React from "react";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import { shake } from "../lib/motion";
import { CopyPlus, Pencil, Plus, Trash2 } from "lucide-react";
import type { AppSettings, DayPreview, FixedRule, WindowInfo } from "../lib/types";
import { sunDay } from "../lib/sun";
import { cn, dateFromKey, describeDays, formatDuration, formatHour, formatMinute, localDate, minuteOfDay, parseClock, presenceHue, presenceLabel, resolveDay, toClock } from "../lib/utils";
import { Choice, DayPicker, DayStrip, Page, Panel, Section, SwitchRow } from "../components/layout";
import { HUE_BLOCK, PresenceGlyph, PresenceSelect } from "../components/presence";
import { Button } from "../components/ui/button";
import { Field } from "../components/ui/field";
import { Input, NumberInput } from "../components/ui/input";
import { Sheet } from "../components/ui/sheet";
import { Switch } from "../components/ui/switch";

type MutateSettings = (update: (draft: AppSettings) => void) => void;
type Notify = (message: string, kind?: "success" | "error" | "neutral", undo?: () => void) => void;

const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri"];
const emptyRule = (): FixedRule => ({ id: crypto.randomUUID(), enabled: true, name: "", days: [...WEEKDAYS], date: null, startTime: "09:00", durationMinutes: 480, availability: "Available", activity: "Available", statusMessage: null, priority: 50 });

const TEMPLATES: Array<{ label: string; rule: Partial<FixedRule> }> = [
  { label: "Work hours", rule: { name: "Work hours", startTime: "09:00", durationMinutes: 480, availability: "Available", activity: "Available", statusMessage: "Working, back around {end}", priority: 50 } },
  { label: "Lunch break", rule: { name: "Lunch break", startTime: "13:00", durationMinutes: 45, availability: "Away", activity: "Away", statusMessage: "Lunch, back around {end}", priority: 60 } },
  { label: "Focus time", rule: { name: "Focus time", startTime: "10:00", durationMinutes: 120, availability: "DoNotDisturb", activity: "Presenting", statusMessage: "Focus time, back around {end}", priority: 70 } },
  { label: "Meeting block", rule: { name: "Meeting block", startTime: "14:00", durationMinutes: 60, availability: "DoNotDisturb", activity: "Presenting", statusMessage: "In a meeting, do not disturb", priority: 70 } },
];

const startMinute = (rule: FixedRule) => parseClock(rule.startTime) ?? 0;
const ruleTimes = (rule: FixedRule) => `${formatMinute(startMinute(rule))} to ${formatMinute(startMinute(rule) + rule.durationMinutes)}`;
const ruleDays = (rule: FixedRule) => (rule.date ? dateFromKey(rule.date).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }) : describeDays(rule.days));

export function Schedule({ settings, mutateSettings, notify, week, now, onOpenPrayer }: { settings: AppSettings; mutateSettings: MutateSettings; notify: Notify; week: DayPreview[] | null; now: Date; onOpenPrayer: () => void }) {
  const [rows] = useAutoAnimate<HTMLDivElement>({ duration: 220 });
  const [editor, setEditorState] = React.useState<{ rule: FixedRule; isNew: boolean; session: number } | null>(null);
  // Every opening is its own session, so abandoned edits never reappear.
  const sessions = React.useRef(0);
  const setEditor = (next: { rule: FixedRule; isNew: boolean } | null) => setEditorState(next && { ...next, session: ++sessions.current });
  // Keeps the last rule on screen while the sheet slides away.
  const lastEditor = React.useRef(editor);
  if (editor) lastEditor.current = editor;
  const shown = editor ?? lastEditor.current;

  function commit(rule: FixedRule) {
    mutateSettings((draft) => {
      const index = draft.fixedRules.findIndex((r) => r.id === rule.id);
      if (index >= 0) draft.fixedRules[index] = rule;
      else draft.fixedRules.push(rule);
    });
    setEditor(null);
  }
  function remove(rule: FixedRule) {
    const previous = settings.fixedRules;
    mutateSettings((draft) => { draft.fixedRules = draft.fixedRules.filter((r) => r.id !== rule.id); });
    notify(`${rule.name} deleted`, "neutral", () => mutateSettings((draft) => { draft.fixedRules = previous; }));
  }
  function duplicate(rule: FixedRule) {
    mutateSettings((draft) => {
      const index = draft.fixedRules.findIndex((r) => r.id === rule.id);
      draft.fixedRules.splice(index + 1, 0, { ...structuredClone(rule), id: crypto.randomUUID(), name: `${rule.name} copy` });
    });
    notify(`${rule.name} duplicated`);
  }
  function openWindow(window: WindowInfo) {
    const rule = settings.fixedRules.find((r) => r.id === window.ruleId);
    if (rule) setEditor({ rule: structuredClone(rule), isNew: false });
    else if (window.prayer) onOpenPrayer();
  }

  return (
    <Page title="Schedule" intro="Rules set your Teams status at the times you choose." actions={<Button className="fx-turn" onClick={() => setEditor({ rule: emptyRule(), isNew: true })}><Plus />New rule</Button>}>
      <div className="grid items-start gap-10 broad:grid-cols-[minmax(460px,30%)_minmax(0,1fr)] broad:gap-8">
        {settings.fixedRules.length === 0 ? (
          <div className="rounded-lg border border-dashed border-line px-6 py-9 text-center">
            <p className="font-medium">No rules yet</p>
            <p className="mb-4 mt-1 text-ink-soft">Start from one of these, or create your own.</p>
            <div className="flex flex-wrap justify-center gap-2">{TEMPLATES.map((template) => <Choice key={template.label} onClick={() => setEditor({ rule: { ...emptyRule(), ...template.rule }, isNew: true })}>{template.label}</Choice>)}</div>
          </div>
        ) : (
          <Panel ref={rows}>
            {settings.fixedRules.map((rule) => (
              <div key={rule.id} className="rule-row px-5 py-3.5">
                <Switch aria-label={`${rule.name} enabled`} checked={rule.enabled} onCheckedChange={(enabled) => mutateSettings((draft) => { const target = draft.fixedRules.find((r) => r.id === rule.id); if (target) target.enabled = enabled; })} />
                <PresenceGlyph availability={rule.availability} className={cn("size-6 transition-opacity", !rule.enabled && "opacity-40")} />
                <div className={cn("min-w-0 transition-colors", rule.enabled ? "text-ink-soft" : "text-ink-faint")}>
                  <div className={cn("truncate text-base font-semibold", rule.enabled && "text-ink")}>{rule.name}</div>
                  <div className="truncate broad:whitespace-normal broad:[text-wrap:balance]">{presenceLabel(rule.availability, rule.activity)}, {ruleTimes(rule)}</div>
                </div>
                <div className="hidden text-right min-[820px]:block broad:mt-2 broad:flex broad:items-center broad:gap-3 broad:text-left">
                  {rule.date ? <div className="text-xs font-medium">{ruleDays(rule)}</div> : <><span className="sr-only">{ruleDays(rule)}</span><DayStrip days={rule.days} muted={!rule.enabled} /></>}
                  <div className="mt-1 text-2xs text-ink-faint broad:mt-0">Priority {rule.priority}</div>
                </div>
                <div className="flex shrink-0">
                  <Button variant="quiet" size="icon" className="fx-tilt" title="Edit" aria-label={`Edit ${rule.name}`} onClick={() => setEditor({ rule: structuredClone(rule), isNew: false })}><Pencil /></Button>
                  <Button variant="quiet" size="icon" className="fx-grow" title="Duplicate" aria-label={`Duplicate ${rule.name}`} onClick={() => duplicate(rule)}><CopyPlus /></Button>
                  <Button variant="danger" size="icon" className="fx-bin" title="Delete" aria-label={`Delete ${rule.name}`} onClick={() => remove(rule)}><Trash2 /></Button>
                </div>
              </div>
            ))}
          </Panel>
        )}
        <Section title="Next 7 days" note="Where windows overlap, the higher priority sits on top and wins.">
          <WeekCalendar days={week} settings={settings} now={now} onOpen={openWindow} />
        </Section>
      </div>
      {shown && <RuleSheet key={shown.session} open={!!editor} initial={shown.rule} isNew={shown.isNew} prayerPriority={settings.prayer.enabled ? Math.max(...settings.prayer.prayers.map((p) => p.priority)) : null} onClose={() => setEditor(null)} onSubmit={commit} />}
    </Page>
  );
}

function RuleSheet({ open, initial, isNew, prayerPriority, onClose, onSubmit }: { open: boolean; initial: FixedRule; isNew: boolean; prayerPriority: number | null; onClose: () => void; onSubmit: (rule: FixedRule) => void }) {
  const [rule, setRule] = React.useState(initial);
  const [error, setError] = React.useState<string | null>(null);
  const formId = React.useId();
  const footer = React.useRef<HTMLDivElement>(null);
  const reject = (reason: string) => { setError(reason); shake(footer.current); };
  const patch = (changes: Partial<FixedRule>) => { setRule((current) => ({ ...current, ...changes })); setError(null); };
  const start = startMinute(rule);
  const preview = rule.statusMessage?.replace(/\{end\}/g, toClock(start + rule.durationMinutes)).replace(/\{time\}/g, toClock(start)).replace(/\{rule\}|\{prayer\}/g, rule.name || "this rule");

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!rule.name.trim()) return reject("Give the rule a name.");
    if (!rule.date && rule.days.length === 0) return reject("Pick at least one day, or switch to a single date.");
    if (rule.durationMinutes < 5) return reject("The window has to last at least 5 minutes.");
    onSubmit({ ...rule, name: rule.name.trim() });
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={isNew ? "New rule" : "Edit rule"}
      footer={
        <div ref={footer} className="flex items-center justify-between gap-4">
          {error ? <p role="alert" className="text-sm font-medium text-busy-ink">{error}</p> : <p className="text-xs text-ink-soft">{ruleDays(rule)}, {ruleTimes(rule)}</p>}
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" form={formId}>{isNew ? "Add rule" : "Update rule"}</Button>
          </div>
        </div>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-5" noValidate>
        {isNew && (
          <div>
            <div className="mb-1.5 text-xs font-medium text-ink-soft">Start from</div>
            <div className="grid grid-cols-2 gap-1.5">{TEMPLATES.map((template) => <Choice key={template.label} selected={rule.name === template.rule.name} onClick={() => patch({ ...emptyRule(), id: rule.id, ...template.rule })}>{template.label}</Choice>)}</div>
          </div>
        )}
        <Field label="Name"><Input autoFocus value={rule.name} onChange={(event) => patch({ name: event.target.value })} placeholder="Work hours" /></Field>
        <Field label="Status in Teams"><PresenceSelect availability={rule.availability} activity={rule.activity} onChange={patch} /></Field>

        <div>
          <div className="mb-1.5 text-xs font-medium text-ink-soft">Repeats</div>
          <div className="mb-2 grid grid-cols-2 gap-1.5">
            <Choice selected={!rule.date} onClick={() => patch({ date: null })}>Every week</Choice>
            <Choice selected={!!rule.date} onClick={() => patch({ date: rule.date ?? localDate(new Date()) })}>One date</Choice>
          </div>
          {rule.date
            ? <Input type="date" aria-label="Date" value={rule.date} onChange={(event) => { if (event.target.value) patch({ date: event.target.value }); }} />
            : <DayPicker days={rule.days} onChange={(days) => patch({ days })} />}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts"><Input type="time" value={rule.startTime} onChange={(event) => { if (event.target.value) patch({ startTime: event.target.value }); }} /></Field>
          <Field label="Ends" hint={`Lasts ${formatDuration(rule.durationMinutes)}`}>
            <Input type="time" value={toClock(start + rule.durationMinutes)} onChange={(event) => { const end = parseClock(event.target.value); if (end !== null) patch({ durationMinutes: (end - start + 1440) % 1440 || 1440 }); }} />
          </Field>
        </div>

        <Field label="Status message" hint={preview ? `Shows as “${preview}”` : "Leave empty for no message. {end} becomes the time the window ends."}>
          <Input value={rule.statusMessage ?? ""} maxLength={280} onChange={(event) => patch({ statusMessage: event.target.value || null })} placeholder="Working, back around {end}" />
        </Field>
        <Field label="Priority" hint={`When windows overlap, the higher number wins.${prayerPriority === null ? "" : ` Prayer times use ${prayerPriority}.`}`}>
          <NumberInput aria-label="Priority" className="w-40" stepBy={10} min={-100} max={100} value={rule.priority} onChange={(priority) => patch({ priority })} />
        </Field>
        <Panel><SwitchRow title="Rule is on" note="Rules that are off stay saved but do nothing." checked={rule.enabled} onChange={(enabled) => patch({ enabled })} /></Panel>
      </form>
    </Sheet>
  );
}

/** Pixels per hour: the least that stays readable, up to what fills a tall window. */
const MIN_HOUR = 30;
const MAX_HOUR = 52;
/** Everything above and below the calendar's hours when it sits beside the rules. */
const CALENDAR_CHROME = 290;

function useWindowSize() {
  const [size, setSize] = React.useState({ width: window.innerWidth, height: window.innerHeight });
  React.useEffect(() => {
    const measure = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  return size;
}

/** Windows that cross midnight continue at the top of the following day. */
function spillOver(days: DayPreview[]) {
  return days.map((day, i) => {
    const carried = (days[i - 1]?.windows ?? []).filter((w) => w.endMinutes > 1440).map((w) => ({ ...w, key: `${w.key}:next`, startMinutes: 0, endMinutes: w.endMinutes - 1440 }));
    return { date: day.date, windows: [...carried, ...day.windows].sort((a, b) => a.priority - b.priority || a.startMinutes - b.startMinutes) };
  });
}

function WeekCalendar({ days, settings, now, onOpen }: { days: DayPreview[] | null; settings: AppSettings; now: Date; onOpen: (window: WindowInfo) => void }) {
  const { timeZone: zone, prayer: { latitude, longitude } } = settings;
  const columns = React.useMemo(() => (days ? spillOver(days).map((day) => ({ ...day, sun: sunDay(day.date, zone, latitude, longitude) })) : null), [days, zone, latitude, longitude]);
  const view = useWindowSize();
  if (!columns) return <div className="h-[420px] animate-pulse rounded-lg bg-surface" />;

  const all = columns.flatMap((column) => column.windows);
  // Crop the empty hours at both ends of the day, keeping an hour of air.
  const first = Math.max(0, Math.floor(Math.min(480, ...all.map((w) => w.startMinutes)) / 60) - 1);
  const last = Math.min(24, Math.ceil(Math.max(1080, ...all.map((w) => Math.min(w.endMinutes, 1440))) / 60) + 1);
  const HOUR = view.width < 1600 ? MIN_HOUR : Math.round(Math.min(MAX_HOUR, Math.max(MIN_HOUR, (view.height - CALENDAR_CHROME) / (last - first))));
  const top = (minute: number) => ((Math.min(Math.max(minute, first * 60), last * 60) - first * 60) / 60) * HOUR;
  const height = (last - first) * HOUR;
  const today = localDate(now, zone);
  const nowMinute = minuteOfDay(now, zone);
  const active = resolveDay(columns.find((column) => column.date === today)?.windows ?? []).find((segment) => segment.from <= nowMinute && segment.to > nowMinute)?.window.key;
  const isNowVisible = (date: string) => date === today && nowMinute >= first * 60 && nowMinute <= last * 60;
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);

  return (
    <div className="overflow-x-auto rounded-lg bg-surface pb-3 pr-3">
      <div className="grid min-w-[560px] grid-cols-[58px_repeat(7,minmax(0,1fr))]">
        <div />
        {columns.map(({ date }) => {
          const day = dateFromKey(date);
          const isToday = date === today;
          return (
            <div key={date} className="flex items-center justify-center gap-1.5 py-3 text-sm">
              <span className={isToday ? "font-semibold" : "text-ink-soft"}>{day.toLocaleDateString([], { weekday: "short" })}</span>
              <span className={cn("tabular-nums", isToday ? "grid h-6 min-w-6 place-items-center rounded-md bg-ink px-1 font-semibold text-ink-inverse" : "text-ink-faint")}>{day.getDate()}</span>
            </div>
          );
        })}
        <div className="relative" style={{ height }}>
          {hours.map((hour, i) => (i % 2 === 0 || last - first < 10) && hour < last && <span key={hour} className="type-narrow absolute right-2.5 -translate-y-1/2 whitespace-nowrap text-2xs tabular-nums text-ink-faint" style={{ top: (hour - first) * HOUR }}>{i === 0 ? "" : formatHour(hour)}</span>)}
        </div>
        {columns.map(({ date, windows, sun }) => (
          <div key={date} className="relative border-l border-line" style={{ height }}>
            {sun.sunrise !== null && <div className="absolute inset-x-0 top-0 bg-canvas" style={{ height: top(sun.sunrise) }} />}
            {sun.sunset !== null && <div className="absolute inset-x-0 bottom-0 bg-canvas" style={{ top: top(sun.sunset) }} />}
            <div className="absolute inset-0" style={{ backgroundImage: `repeating-linear-gradient(to bottom, rgb(var(--line) / .8) 0 1px, transparent 1px ${HOUR * 2}px)` }} />
            {isNowVisible(date) && <div aria-hidden className="pointer-events-none absolute left-0 right-1 h-0.5 -translate-y-1/2 bg-ink" style={{ top: top(nowMinute) }} />}
            {windows.map((window) => {
              const blockTop = top(window.startMinutes);
              const blockHeight = Math.max(15, top(window.endMinutes) - blockTop - 1);
              const label = `${window.label}, ${presenceLabel(window.availability, window.activity)}, ${formatMinute(window.startMinutes)} to ${formatMinute(window.endMinutes)}`;
              const short = blockHeight < 42; // Room for the name only.
              const wraps = blockHeight >= 76; // Room for long text to continue on a second line.
              return (
                <button
                  key={window.key}
                  type="button"
                  title={label}
                  aria-label={`${dateFromKey(date).toLocaleDateString([], { weekday: "long" })}: ${label}`}
                  onClick={() => onOpen(window)}
                  className={cn("type-narrow absolute inset-x-1 flex flex-col items-stretch overflow-hidden rounded-sm text-left text-2xs font-semibold ring-1 ring-surface transition-[filter,transform] active:scale-[.98] hover:brightness-95 dark:hover:brightness-125", HUE_BLOCK[presenceHue(window.availability)], date === today && window.key === active && settings.schedulerEnabled && "ring-2 ring-ink", short ? "justify-center px-1.5 leading-[13px]" : "px-2 py-1.5")}
                  style={{ top: blockTop, height: blockHeight }}
                >
                  <span className="flex items-center gap-1.5"><PresenceGlyph availability={window.availability} className={short ? "size-2.5" : "size-3"} /><span className={wraps ? "min-w-0" : "truncate"}>{window.prayer ? window.label.replace(/ prayer$/, "") : window.label}</span></span>
                  {!short && <span className={cn("mt-0.5 block font-medium", wraps ? "[text-wrap:balance]" : "truncate")}>{formatMinute(window.startMinutes)} to {formatMinute(window.endMinutes)}</span>}
                </button>
              );
            })}
            {isNowVisible(date) && <span aria-hidden className="pointer-events-none absolute -left-1 z-20 size-2 -translate-y-1/2 rounded-full bg-ink" style={{ top: top(nowMinute) }} />}
          </div>
        ))}
      </div>
    </div>
  );
}
