import * as React from "react";
import { Check, ChevronLeft } from "lucide-react";
import type { AppSettings, Dashboard, DeviceLoginInfo } from "../lib/types";
import { skyAt, skyStyle } from "../lib/sun";
import { cn } from "../lib/utils";
import { Stars } from "../components/day-sky";
import { DayPicker, Notice, Panel, SwitchRow } from "../components/layout";
import { Button } from "../components/ui/button";
import { Field } from "../components/ui/field";
import { Input, NumberInput } from "../components/ui/input";
import { AccountSummary, BackendPicker, DeviceCode, TeamsAppNotes } from "./connection";

export interface WorkPreset { enabled: boolean; start: string; end: string; days: string[] }

// Setup runs from first light to midday: each step lifts the sun a little higher.
// `sun` is where it sits down the panel, in percent; the horizon is at 82.
const STEPS = [
  { id: "connect", title: "Connect to Teams", altitude: -11, sun: 92, intro: "Choose how this app should set your status." },
  { id: "timezone", title: "Where you are", altitude: -5, sun: 90, intro: "Your rules run in this time zone, and prayer times use this location. Both were detected for you." },
  { id: "prayer", title: "Prayer times", altitude: -0.8, sun: 82, intro: "Show Do not disturb during each prayer. Times are worked out on this device, and every prayer can be changed later." },
  { id: "work", title: "Work hours", altitude: 6, sun: 64, intro: "Show as Available through your workday." },
  { id: "startup", title: "Launch at login", altitude: 16, sun: 48, intro: "Your status only updates while the app is running. It starts hidden in the tray." },
  { id: "test", title: "Try it out", altitude: 40, sun: 33, intro: "Set yourself to Available for 15 minutes to check that everything works." },
] as const;

export function Onboarding({ settings, mutateSettings, dashboard, deviceLogin, setDeviceLogin, onSignIn, launchAtLogin, onToggleLaunch, onTest, onComplete, notify }: {
  settings: AppSettings;
  mutateSettings: (update: (draft: AppSettings) => void) => void;
  dashboard: Dashboard | null;
  deviceLogin: DeviceLoginInfo | null;
  setDeviceLogin: (login: null) => void;
  onSignIn: () => void;
  launchAtLogin: boolean;
  onToggleLaunch: (enabled: boolean) => void;
  onTest: () => void;
  onComplete: (preset: WorkPreset | null) => void;
  notify: (message: string, kind?: "success" | "error" | "neutral") => void;
}) {
  const [step, setStep] = React.useState(0);
  const [preset, setPreset] = React.useState<WorkPreset>({ enabled: true, start: "09:00", end: "17:00", days: ["mon", "tue", "wed", "thu", "fri"] });
  const auth = dashboard?.auth;
  const usesTeamsApp = settings.presenceBackend === "teamsApp";
  const ready = usesTeamsApp || !!auth?.signedIn;
  const current = STEPS[step];
  const last = step === STEPS.length - 1;
  const sky = skyAt(current.altitude);

  return (
    <div className="grid h-full grid-cols-1 min-[820px]:grid-cols-[minmax(280px,38%)_1fr]">
      <aside className="sky dark relative hidden overflow-hidden text-white min-[820px]:block" style={{ ...skyStyle(sky), "--ground": "18%", transitionDuration: ".9s" } as React.CSSProperties}>
        <Stars opacity={sky.stars} />
        <div className="sun-body absolute left-1/2 size-16 -translate-x-1/2 -translate-y-1/2 rounded-full transition-[top] duration-1000 ease-out" style={{ top: `${current.sun}%` }} />
        <div className="absolute inset-x-0 bottom-0 h-[18%] border-t border-white/35 bg-night" />
        <div className="relative p-9">
          <p className="type-wide text-[2rem] font-semibold leading-[1.08] tracking-tight">Set your day once. Teams follows it.</p>
        </div>
      </aside>

      <main className="flex min-h-0 flex-col">
        <div className="px-8 pt-7 min-[820px]:px-12"><div className="mx-auto flex max-w-[560px] items-center justify-between">
          <ol className="flex gap-1.5" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
            {STEPS.map((item, index) => <li key={item.id} aria-current={index === step ? "step" : undefined} title={item.title} className={cn("h-1.5 rounded-full transition-all duration-300", index === step ? "w-7 bg-ink" : index < step ? "w-3 bg-ink/55" : "w-3 bg-ink/15")} />)}
          </ol>
          <Button variant="quiet" size="sm" className="-mr-2.5" onClick={() => onComplete(null)}>Skip setup</Button>
        </div></div>
        <div className="min-h-0 flex-1 overflow-y-auto px-8 py-9 min-[820px]:px-12">
          <div key={current.id} className="rise mx-auto max-w-[560px]">
            <h1 className="text-[1.75rem] font-semibold leading-tight tracking-tight">{current.title}</h1>
            <p className="mb-7 mt-2 max-w-[60ch] text-base text-ink-soft">{current.intro}</p>
            <div className="space-y-4">
              {current.id === "connect" && (
                <>
                  <BackendPicker settings={settings} mutateSettings={mutateSettings} />
                  {usesTeamsApp ? <TeamsAppNotes /> : (
                    <>
                      <AccountSummary dashboard={dashboard}><Button variant={auth?.signedIn ? "outline" : "primary"} disabled={auth?.pendingDeviceLogin} onClick={onSignIn}>{auth?.signedIn ? "Sign in again" : "Sign in"}</Button></AccountSummary>
                      {deviceLogin && <DeviceCode login={deviceLogin} onCancel={() => setDeviceLogin(null)} onCopyFailed={() => notify("Could not copy the code. Select it and copy it yourself.", "error")} />}
                      {!auth?.signedIn && !deviceLogin && <p className="text-xs text-ink-faint">You can finish setup now and sign in later under Connection. Your status will not change until you do.</p>}
                    </>
                  )}
                </>
              )}
              {current.id === "timezone" && (
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Time zone for rules"><Input value={settings.timeZone} onChange={(event) => mutateSettings((draft) => { draft.timeZone = event.target.value; })} /></Field>
                  <Field label="Time zone for prayers"><Input value={settings.prayer.timeZone} onChange={(event) => mutateSettings((draft) => { draft.prayer.timeZone = event.target.value; })} /></Field>
                  <Field label="Latitude"><NumberInput step="0.0001" value={settings.prayer.latitude} onChange={(value) => mutateSettings((draft) => { draft.prayer.latitude = value; })} /></Field>
                  <Field label="Longitude"><NumberInput step="0.0001" value={settings.prayer.longitude} onChange={(value) => mutateSettings((draft) => { draft.prayer.longitude = value; })} /></Field>
                </div>
              )}
              {current.id === "prayer" && <Panel><SwitchRow title="Change my status for prayers" note="Fajr, Dhuhr, Asr, Maghrib and Isha, using the Egyptian General Authority method." checked={settings.prayer.enabled} onChange={(value) => mutateSettings((draft) => { draft.prayer.enabled = value; })} /></Panel>}
              {current.id === "work" && (
                <>
                  <Panel><SwitchRow title="Add a work hours rule" note="Also sets the message “Working, back around” with the time you finish." checked={preset.enabled} onChange={(enabled) => setPreset({ ...preset, enabled })} /></Panel>
                  {preset.enabled && (
                    <div className="rise space-y-4">
                      <div className="grid grid-cols-2 gap-4">
                        <Field label="Starts"><Input type="time" value={preset.start} onChange={(event) => { if (event.target.value) setPreset({ ...preset, start: event.target.value }); }} /></Field>
                        <Field label="Ends"><Input type="time" value={preset.end} onChange={(event) => { if (event.target.value) setPreset({ ...preset, end: event.target.value }); }} /></Field>
                      </div>
                      <DayPicker days={preset.days} onChange={(days) => setPreset({ ...preset, days })} />
                    </div>
                  )}
                </>
              )}
              {current.id === "startup" && <Panel><SwitchRow title="Launch at login" note="Recommended, so your schedule keeps running after a restart." checked={launchAtLogin} onChange={onToggleLaunch} /></Panel>}
              {current.id === "test" && (
                <>
                  <Button variant="outline" disabled={!ready} onClick={onTest}>Show Available for 15 min</Button>
                  <p className="text-xs text-ink-faint">{!ready ? "Sign in first to try it, or finish now and try it later from the Overview." : usesTeamsApp ? "Teams has to be open." : "Teams can take a few minutes to show the change."}</p>
                </>
              )}
              {current.id === "timezone" && !settings.timeZone.trim() && <Notice tone="warning">Enter a time zone, such as Africa/Cairo.</Notice>}
            </div>
          </div>
        </div>
        <footer className="border-t border-line px-8 py-5 min-[820px]:px-12"><div className="mx-auto flex max-w-[560px] items-center justify-between">
          <Button variant="quiet" className="fx-back -ml-3.5" disabled={step === 0} onClick={() => setStep(step - 1)}><ChevronLeft />Back</Button>
          {last ? <Button onClick={() => onComplete(preset)}><Check />Finish setup</Button> : <Button onClick={() => setStep(step + 1)}>Continue</Button>}
        </div></footer>
      </main>
    </div>
  );
}
