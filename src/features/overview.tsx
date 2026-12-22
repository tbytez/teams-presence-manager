import * as React from "react";
import { Eraser, Moon, Pause, Play, RefreshCw } from "lucide-react";
import { useAutoAnimate } from "@formkit/auto-animate/react";
import type { AppSettings, Dashboard, DayPreview, WindowInfo } from "../lib/types";
import { sunDay } from "../lib/sun";
import { cn, countdownTo, dateFromKey, formatMoment, formatTime, localDate, minuteOfDay, PRESENCE_OPTIONS, presenceHeadline, presenceHue, presenceKind, presenceLabel, presencePair, resolveDay, waitingRule } from "../lib/utils";
import { DaySky } from "../components/day-sky";
import { Choice, Notice, Section } from "../components/layout";
import { HUE_BORDER, PresenceGlyph } from "../components/presence";
import { Button } from "../components/ui/button";
import { Field } from "../components/ui/field";
import { Input, NumberInput } from "../components/ui/input";

/** The scheduler's label for the fallback window; its end time is only a rolling refresh. */
const OUTSIDE_LABEL = "Outside scheduled windows";

export interface ManualDraft { presence: string; minutes: number; message: string }

const DURATIONS = [{ label: "30 min", minutes: 30 }, { label: "1 h", minutes: 60 }, { label: "2 h", minutes: 120 }];
const PAUSES = [{ label: "30 minutes", mode: "30m" }, { label: "1 hour", mode: "1h" }, { label: "Until next window", mode: "next_window" }, { label: "Until tomorrow", mode: "tomorrow" }];

export function Overview({ settings, dashboard, week, now, paused, overridden, staleWrite, manual, setManual, onRefresh, onApply, onClear, onPause, onResume, onDisableSource, onConnect }: {
  settings: AppSettings;
  dashboard: Dashboard | null;
  week: DayPreview[] | null;
  now: Date;
  paused: boolean;
  overridden: boolean;
  staleWrite: boolean;
  manual: ManualDraft;
  setManual: (draft: ManualDraft) => void;
  onRefresh: () => Promise<void>;
  onApply: () => void;
  onClear: () => void;
  onPause: (mode: string) => void;
  onResume: () => void;
  onDisableSource: (window: WindowInfo) => void;
  onConnect: () => void;
}) {
  const zone = settings.timeZone;
  const today = localDate(now, zone);
  const nowMinute = minuteOfDay(now, zone);
  const { latitude, longitude } = settings.prayer;
  const sun = React.useMemo(() => sunDay(today, zone, latitude, longitude), [today, zone, latitude, longitude]);
  const todayWindows = week?.find((day) => day.date === today)?.windows;
  const segments = React.useMemo(() => (settings.schedulerEnabled ? resolveDay(todayWindows ?? []) : []), [todayWindows, settings.schedulerEnabled]);
  const [refreshing, setRefreshing] = React.useState(false);

  const usesTeamsApp = settings.presenceBackend === "teamsApp";
  const scheduler = dashboard?.scheduler;
  const presence = dashboard?.presence;
  const disconnected = !usesTeamsApp && !!dashboard && !dashboard.auth.signedIn;
  const message = presence?.statusMessage?.message?.content;
  const next = scheduler?.nextWindows[0];
  const problem = dashboard?.presenceError ?? scheduler?.lastError;
  const pair = presencePair(manual.presence);
  const outsideLabel = !settings.schedulerEnabled ? "Automation is off" : settings.outsideScheduleAction === "set" ? `${presenceLabel(settings.outsideAvailability, settings.outsideActivity)}, outside your schedule` : "Nothing scheduled";
  const waiting = waitingRule(scheduler?.activeLabel);
  const headline = disconnected ? "Not connected" : presenceHeadline(presence?.availability);

  const situation = disconnected ? "Connect a Microsoft account so your schedule can reach Teams."
    : paused ? `Automation is paused until ${formatMoment(scheduler?.pausedUntil, now, zone)}. Your status stays as it is.`
    : overridden ? `Set by hand until ${formatMoment(scheduler?.manualOverrideUntil, now, zone)}, then your schedule takes over.`
    : !settings.schedulerEnabled ? "Automation is off, so nothing will change on its own."
    : scheduler?.activeLabel === OUTSIDE_LABEL ? "Nothing is scheduled, so your fallback status is showing."
    : waiting ? `You are busy in Teams, so ${waiting} starts once you are free.`
    : scheduler?.activeLabel ? `${scheduler.activeLabel} until ${formatMoment(scheduler.activeUntil, now, zone)}`
    : "Nothing is scheduled right now.";

  // Animate only a real change of status, never the first paint.
  const [shownHeadline, setShownHeadline] = React.useState({ text: headline, changed: false });
  if (shownHeadline.text !== headline) setShownHeadline({ text: headline, changed: true });

  async function refresh() {
    setRefreshing(true);
    try { await onRefresh(); } finally { setRefreshing(false); }
  }

  return (
    <div>
      <DaySky sun={sun} nowMinute={nowMinute} segments={segments} prayers={settings.prayer.enabled ? dashboard?.prayerTimesToday ?? [] : []} outsideLabel={outsideLabel}>
        <div className="frame pt-5">
          <div className="flex min-h-9 flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-medium">{dateFromKey(today).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</p>
            <div className="flex gap-2">
              <button type="button" className="sky-button fx-spin" onClick={() => void refresh()} disabled={refreshing}><RefreshCw className={cn("size-4", refreshing && "animate-spin")} />Refresh</button>
              <button type="button" className="sky-button fx-tilt" title="Removes the status this app set, so Teams decides again" onClick={onClear}><Eraser className="size-4" />{usesTeamsApp ? "Reset status" : "Clear status"}</button>
            </div>
          </div>
          <div className="mt-6">
            <div key={headline} className="flex items-center gap-4">
              <span className="relative shrink-0">
                {shownHeadline.changed && <span aria-hidden className={cn("badge-ring", HUE_BORDER[presenceHue(presence?.availability)])} />}
                <PresenceGlyph availability={disconnected ? null : presence?.availability} className={cn("size-11 wide:size-[52px]", shownHeadline.changed && "badge-pop")} markClass="stroke-night" />
              </span>
              <h1 className={cn(shownHeadline.changed && "status-swap", "type-wide text-[2.75rem] font-semibold leading-none tracking-[-0.03em] wide:text-[3.5rem]")}><span className="sr-only">Your Teams status: </span>{headline}</h1>
            </div>
            <p className="mt-4 text-base font-medium">{situation}</p>
            <p className="mt-0.5 min-h-[1.4rem] max-w-[70ch] truncate text-base">{message ? `“${message}”` : ""}</p>
            {(paused || disconnected) && (
              <button type="button" className="mt-3 inline-flex h-9 items-center gap-2 rounded-md bg-white px-3.5 text-sm font-semibold text-[#141b38] transition-[background-color,transform] duration-150 hover:bg-white/85 active:scale-[.97]" onClick={paused ? onResume : onConnect}>
                {paused ? <><Play className="size-4" />Resume automation</> : "Connect account"}
              </button>
            )}
          </div>
        </div>
      </DaySky>

      <div className="frame pb-28 pt-7">
        {(problem || staleWrite) && (
          <div className="mb-7 space-y-2">
            {problem && <Notice tone="error">{problem}{(scheduler?.consecutiveFailures ?? 0) > 0 && ` Failed ${scheduler?.consecutiveFailures} times in a row. The app keeps retrying.`}</Notice>}
            {staleWrite && <Notice tone="warning">Teams has not been updated since {formatMoment(scheduler?.lastWriteAt, now, zone)}. Check that you are still signed in under Connection.</Notice>}
          </div>
        )}
        <div className="grid gap-x-10 gap-y-9 min-[900px]:grid-cols-[minmax(0,1fr)_340px] broad:grid-cols-[minmax(0,1fr)_400px_320px]">
          <Section title="Coming up"><Upcoming windows={scheduler?.nextWindows ?? []} next={next} now={now} zone={zone} live={settings.schedulerEnabled && !paused} onDisableSource={onDisableSource} /></Section>

          <div className="space-y-8 broad:contents broad:space-y-0">
            <Section title="Set your status">
              <div className="space-y-4 rounded-lg bg-surface p-4">
                <div role="radiogroup" aria-label="Status" className="grid grid-cols-2 gap-1.5">
                  {PRESENCE_OPTIONS.map((option, index) => {
                    const selected = manual.presence === String(index);
                    return (
                      <button key={option.label} type="button" role="radio" aria-checked={selected} onClick={() => setManual({ ...manual, presence: String(index) })} className={cn("flex h-10 items-center gap-2.5 rounded-md border px-3 text-left text-sm font-medium transition-[color,background-color,border-color,transform] duration-150 active:scale-[.97]", selected ? "border-accent bg-accent/10" : "border-transparent bg-sunken text-ink-soft hover:text-ink")}>
                        <PresenceGlyph availability={option.availability} className={cn("transition-transform duration-300 ease-spring", selected && "scale-[1.22]")} /><span className="truncate">{option.label}</span>
                      </button>
                    );
                  })}
                </div>
                <div>
                  <div className="mb-1.5 text-xs font-medium text-ink-soft">For how long</div>
                  <div className="grid grid-cols-[1fr_auto_auto_auto] gap-1.5">
                    <NumberInput aria-label="Duration in minutes" min={5} max={240} stepBy={5} unit="min" value={manual.minutes} onChange={(minutes) => setManual({ ...manual, minutes })} />
                    {DURATIONS.map((duration) => <Choice key={duration.minutes} className="px-2.5" selected={manual.minutes === duration.minutes} onClick={() => setManual({ ...manual, minutes: duration.minutes })}>{duration.label}</Choice>)}
                  </div>
                </div>
                <Field label="Status message (optional)"><Input value={manual.message} maxLength={280} onChange={(event) => setManual({ ...manual, message: event.target.value })} placeholder="Back in a few minutes" /></Field>
                <Button className="w-full" onClick={onApply}>Show {pair.label} for {manual.minutes} min</Button>
              </div>
            </Section>

            <Section title="Pause automation" note={paused ? undefined : "Your current status stays as it is."}>
              {paused
                ? <Button variant="outline" className="w-full" onClick={onResume}><Play />Resume now</Button>
                : <div className="grid grid-cols-2 gap-1.5">{PAUSES.map((pause) => <Choice key={pause.mode} onClick={() => onPause(pause.mode)}><Pause className="size-3.5" />{pause.label}</Choice>)}</div>}
            </Section>
          </div>
        </div>
      </div>
    </div>
  );
}

/** A list whose rows glide into place when one is added or turned off. */
function List({ className, children }: { className?: string; children: React.ReactNode }) {
  const [ref] = useAutoAnimate<HTMLUListElement>({ duration: 220 });
  return <ul ref={ref} className={className}>{children}</ul>;
}

function Upcoming({ windows, next, now, zone, live, onDisableSource }: { windows: WindowInfo[]; next?: WindowInfo; now: Date; zone: string; live: boolean; onDisableSource: (window: WindowInfo) => void }) {
  if (windows.length === 0) {
    return <p className="rounded-lg border border-dashed border-line px-6 py-10 text-center text-ink-soft">Nothing is coming up. Add a rule under Schedule, or turn on prayer times.</p>;
  }
  const days = new Map<string, WindowInfo[]>();
  for (const window of windows) {
    const key = localDate(new Date(window.start), zone);
    days.set(key, [...(days.get(key) ?? []), window]);
  }
  const today = localDate(now, zone);
  const tomorrow = localDate(new Date(now.getTime() + 86_400_000), zone);
  return (
    <div className="space-y-6">
      {[...days].map(([date, items]) => (
        <div key={date}>
          <h3 className="mb-1 text-sm font-medium text-ink-faint">{date === today ? "Today" : date === tomorrow ? "Tomorrow" : dateFromKey(date).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}</h3>
          <List className="divide-y divide-line">
            {items.map((window) => {
              const isNext = window.key === next?.key;
              return (
                <li key={window.key} className="flex items-center gap-4 py-3">
                  <time dateTime={window.start} className="w-[76px] shrink-0 text-base font-semibold tabular-nums">{formatTime(window.start, zone)}</time>
                  <PresenceGlyph availability={window.availability} className="size-5" markClass="stroke-canvas" />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 truncate font-medium">{window.label}{window.kind === "prayer" && <Moon aria-hidden className="size-3.5 text-ink-faint" />}</div>
                    <div className="text-xs text-ink-faint">{presenceKind(window.availability) === "unknown" ? window.availability : presenceLabel(window.availability, window.activity)} until {formatTime(window.end, zone)}</div>
                  </div>
                  {isNext && live && <span className="shrink-0 rounded-md bg-accent/10 px-2.5 py-1 text-xs font-semibold tabular-nums text-accent-ink">in {countdownTo(window.start, now)}</span>}
                  {(window.ruleId || window.prayer) && <Button variant="quiet" size="sm" className="text-ink-faint" title={`Turn off the rule behind ${window.label}`} onClick={() => onDisableSource(window)}>Turn off</Button>}
                </li>
              );
            })}
          </List>
        </div>
      ))}
    </div>
  );
}
