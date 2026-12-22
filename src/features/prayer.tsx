import * as Collapsible from "@radix-ui/react-collapsible";
import { ChevronDown } from "lucide-react";
import type { AppSettings, Dashboard, PrayerAutomation, PrayerTimeInfo } from "../lib/types";
import { cn, dateFromKey, formatMinute, METHOD_PRESETS, parseClock, titleCase } from "../lib/utils";
import { Notice, Page, Section } from "../components/layout";
import { PresenceSelect } from "../components/presence";
import { Button } from "../components/ui/button";
import { Field } from "../components/ui/field";
import { Input, NumberInput } from "../components/ui/input";
import { Select } from "../components/ui/select";
import { Switch } from "../components/ui/switch";

const METHODS = [...Object.entries(METHOD_PRESETS).map(([value, preset]) => ({ value, label: preset.label })), { value: "custom", label: "Custom" }];

export function Prayer({ settings, dashboard, mutateSettings, previewTimes, previewDate, setPreviewDate, onPreview, today }: {
  settings: AppSettings;
  dashboard: Dashboard | null;
  mutateSettings: (update: (draft: AppSettings) => void) => void;
  previewTimes: { date: string; times: PrayerTimeInfo[] } | null;
  previewDate: string;
  setPreviewDate: (date: string) => void;
  onPreview: () => void;
  /** Today in the schedule's time zone, YYYY-MM-DD. */
  today: string;
}) {
  const prayer = settings.prayer;
  const times = new Map((previewTimes?.times ?? dashboard?.prayerTimesToday ?? []).map((time) => [time.prayer, time]));
  const update = (change: (draft: AppSettings["prayer"]) => void) => mutateSettings((draft) => change(draft.prayer));
  const updateRow = (name: string, change: (row: PrayerAutomation) => void) => update((draft) => { const row = draft.prayers.find((p) => p.prayer === name); if (row) change(row); });
  const shownDay = previewTimes?.date ? dateFromKey(previewTimes.date).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" }) : "today";

  return (
    <Page
      title="Prayer times"
      intro="Change your status around each prayer. Times are worked out on this device from the sun’s position."
      actions={<label className="flex cursor-pointer items-center gap-3 font-medium">{prayer.enabled ? "On" : "Off"}<Switch aria-label="Prayer automation" checked={prayer.enabled} onCheckedChange={(enabled) => update((draft) => { draft.enabled = enabled; })} /></label>}
    >
      <div className="grid items-start gap-10 broad:grid-cols-[minmax(0,1fr)_minmax(380px,29%)] broad:gap-8">
        <Section
          title="Prayers"
          note={`Showing times for ${shownDay}.`}
          actions={
            <div className="flex items-center gap-2">
              <Input type="date" aria-label="Date to preview" className="w-40" value={previewDate || today} onChange={(event) => setPreviewDate(event.target.value)} />
              <Button variant="outline" title="Saves your settings, then recalculates" onClick={onPreview}>Show times</Button>
            </div>
          }
        >
          {dashboard?.prayerError && <Notice tone="error" className="mb-3">{dashboard.prayerError}</Notice>}
          <div className={cn("rounded-lg bg-surface transition-opacity", !prayer.enabled && "opacity-60")}>
            <div aria-hidden className="prayer-head border-b border-line px-4 pb-2 pt-3 text-xs font-medium text-ink-faint"><span /><span>Prayer</span><span>Offset</span><span>Lasts</span><span>Status in Teams</span><span>Message</span></div>
            <div className="divide-y divide-line">
            {prayer.prayers.map((item) => {
              const time = times.get(item.prayer);
              const name = time?.displayName ?? titleCase(item.prayer);
              const at = time ? parseClock(time.localTime) : null;
              return (
                <div key={item.prayer} className="prayer-row px-4 py-3">
                  <Switch aria-label={`${name} enabled`} checked={item.enabled} onCheckedChange={(enabled) => updateRow(item.prayer, (row) => { row.enabled = enabled; })} />
                  <div className={cn("transition-colors", !item.enabled && "text-ink-faint")}>
                    <div className={cn("text-xs font-medium", item.enabled && "text-ink-soft")}>{name}</div>
                    <div className="type-wide whitespace-nowrap text-lg font-semibold tabular-nums">{at === null ? time?.localTime ?? "Not known" : formatMinute(at)}</div>
                  </div>
                  <div><span className="mb-1 block text-xs text-ink-faint min-[960px]:hidden">Offset</span><NumberInput aria-label={`${name} offset in minutes`} stepBy={5} unit="min" min={-180} max={180} value={item.offsetMinutes} onChange={(value) => updateRow(item.prayer, (row) => { row.offsetMinutes = value; })} /></div>
                  <div><span className="mb-1 block text-xs text-ink-faint min-[960px]:hidden">Lasts</span><NumberInput aria-label={`${name} duration in minutes`} stepBy={5} unit="min" min={5} max={240} value={item.durationMinutes} onChange={(value) => updateRow(item.prayer, (row) => { row.durationMinutes = value; })} /></div>
                  <PresenceSelect aria-label={`${name} status`} availability={item.availability} activity={item.activity} onChange={(pair) => updateRow(item.prayer, (row) => { row.availability = pair.availability; row.activity = pair.activity; })} />
                  <Input aria-label={`${name} status message`} value={item.statusMessage ?? ""} maxLength={280} placeholder="No message" onChange={(event) => updateRow(item.prayer, (row) => { row.statusMessage = event.target.value || null; })} />
                </div>
              );
            })}
            </div>
          </div>
        </Section>

        <Section title="Location and method" note="Match these to your local authority. Use the fine-tuning options if your mosque differs by a few minutes.">
          <div className="rounded-lg bg-surface p-5">
            <div className="grid gap-4 min-[820px]:grid-cols-4 broad:grid-cols-2">
              <Field label="Calculation method" className="min-[820px]:col-span-2">
                <Select value={prayer.method} options={METHODS} onChange={(method) => update((draft) => { draft.method = method; const preset = METHOD_PRESETS[method]; if (preset) { draft.fajrAngle = preset.fajr; draft.ishaAngle = preset.isha; draft.ishaIntervalMinutes = preset.ishaInterval; } })} />
              </Field>
              <Field label="Asr" className="min-[820px]:col-span-2">
                <Select value={String(prayer.asrShadowFactor)} options={[{ value: "1", label: "Standard, shadow factor 1" }, { value: "2", label: "Hanafi, shadow factor 2" }]} onChange={(value) => update((draft) => { draft.asrShadowFactor = Number(value); })} />
              </Field>
              <Field label="Latitude"><NumberInput step="0.0001" value={prayer.latitude} onChange={(value) => update((draft) => { draft.latitude = value; })} /></Field>
              <Field label="Longitude"><NumberInput step="0.0001" value={prayer.longitude} onChange={(value) => update((draft) => { draft.longitude = value; })} /></Field>
              <Field label="Time zone" className="min-[820px]:col-span-2"><Input value={prayer.timeZone} onChange={(event) => update((draft) => { draft.timeZone = event.target.value; })} /></Field>
            </div>
            <Collapsible.Root className="mt-4 border-t border-line pt-3">
              <Collapsible.Trigger className="group -mx-2 flex h-9 items-center gap-2 rounded-md px-2 font-medium text-ink-soft hover:text-ink">
                <ChevronDown className="size-4 -rotate-90 transition-transform group-data-[state=open]:rotate-0" />Fine-tune angles and offsets
              </Collapsible.Trigger>
              <Collapsible.Content className="fold overflow-hidden">
                <div className="grid gap-4 p-0.5 pt-3 min-[820px]:grid-cols-3 broad:grid-cols-2">
                  <Field label="Fajr angle"><NumberInput unit="°" step="0.1" value={prayer.fajrAngle} onChange={(value) => update((draft) => { draft.fajrAngle = value; draft.method = "custom"; })} /></Field>
                  <Field label="Isha angle"><NumberInput unit="°" step="0.1" value={prayer.ishaAngle} onChange={(value) => update((draft) => { draft.ishaAngle = value; draft.method = "custom"; })} /></Field>
                  <Field label="Isha after Maghrib" hint="Set above 0 to use this instead of the angle."><NumberInput unit="min" value={prayer.ishaIntervalMinutes} onChange={(value) => update((draft) => { draft.ishaIntervalMinutes = value; draft.method = "custom"; })} /></Field>
                  <Field label="Dhuhr adjustment"><NumberInput unit="min" value={prayer.dhuhrAdjustmentMinutes} onChange={(value) => update((draft) => { draft.dhuhrAdjustmentMinutes = value; })} /></Field>
                  <Field label="Maghrib adjustment"><NumberInput unit="min" value={prayer.maghribOffsetMinutes} onChange={(value) => update((draft) => { draft.maghribOffsetMinutes = value; })} /></Field>
                  <Field label="High latitude rule">
                    <Select value={prayer.highLatitudeRule} options={[{ value: "middleOfNight", label: "Middle of the night" }, { value: "seventhOfNight", label: "Seventh of the night" }, { value: "twilightAngle", label: "Twilight angle" }]} onChange={(value) => update((draft) => { draft.highLatitudeRule = value; })} />
                  </Field>
                </div>
              </Collapsible.Content>
            </Collapsible.Root>
          </div>
        </Section>
      </div>
    </Page>
  );
}
