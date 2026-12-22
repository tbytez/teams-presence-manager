import * as React from "react";
import { apiInvoke } from "../lib/tauri";
import type { AppSettings, Dashboard, RollbackOptions, UpdateCheckResult } from "../lib/types";
import { formatDateTime } from "../lib/utils";
import { Notice, Page, Panel, Section, SettingRow, SwitchRow } from "../components/layout";
import { PresenceSelect } from "../components/presence";
import { Button } from "../components/ui/button";
import { Input, NumberInput } from "../components/ui/input";
import { Select } from "../components/ui/select";

export function Advanced({ settings, dashboard, mutateSettings, launchAtLogin, onToggleLaunch, appVersion, updateState, checkingUpdates, onCheckUpdates }: {
  settings: AppSettings;
  dashboard: Dashboard | null;
  mutateSettings: (update: (draft: AppSettings) => void) => void;
  launchAtLogin: boolean;
  onToggleLaunch: (enabled: boolean) => void;
  appVersion: string;
  updateState: UpdateCheckResult | null;
  checkingUpdates: boolean;
  onCheckUpdates: () => void;
}) {
  const scheduler = dashboard?.scheduler;
  const zone = settings.timeZone;
  const activity: Array<[string, string]> = [
    ["Scheduler", scheduler?.running ? "Running" : "Stopped"],
    ["Active rule", scheduler?.activeLabel ?? "None"],
    ["Active until", scheduler?.activeUntil ? formatDateTime(scheduler.activeUntil, zone) : "Not active"],
    ["Paused until", scheduler?.pausedUntil ? formatDateTime(scheduler.pausedUntil, zone) : "Not paused"],
    ["Last check", formatDateTime(scheduler?.lastTickAt, zone)],
    ["Last sent to Teams", formatDateTime(scheduler?.lastWriteAt, zone)],
    ["Updates sent", String(scheduler?.totalWrites ?? 0)],
    ["Failures in a row", String(scheduler?.consecutiveFailures ?? 0)],
    ["Last event", scheduler?.lastEvent ?? "None yet"],
  ];
  const updateMessage = updateState?.status === "downloading" ? `Downloading version ${updateState.version}.`
    : updateState?.status === "ready" ? `Version ${updateState.version} is ready. See the countdown at the bottom right of your screen.`
    : updateState?.status === "postponed" ? `Version ${updateState.version} was not installed. Check for updates to install it, or wait until the app next starts.`
    : updateState?.status === "installed" ? `Version ${updateState.version} is installed. Restarting now.`
    : updateState?.status === "up-to-date" ? "You have the latest version."
    : "Checks every 4 hours. A 60-second countdown lets you stop the restart.";

  return (
    <Page title="Advanced" intro="How automation behaves, and what it has been doing.">
      <div className="grid items-start gap-x-8 gap-y-9 min-[960px]:grid-cols-[minmax(0,1fr)_320px] broad:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_340px]">
        <div className="grid items-start gap-x-8 gap-y-9 broad:col-span-2 broad:grid-cols-2">
          <Section title="Automation">
            <Panel>
              <SwitchRow title="Change my status automatically" note="The master switch for every rule and prayer." checked={settings.schedulerEnabled} onChange={(value) => mutateSettings((draft) => { draft.schedulerEnabled = value; })} />
              <SettingRow title="Outside your schedule" note="What happens when no rule or prayer is active.">
                <Select aria-label="Outside your schedule" className="w-56 shrink-0" value={settings.outsideScheduleAction} options={[{ value: "clear", label: "Clear this app’s status" }, { value: "set", label: "Show a fallback status" }]} onChange={(value) => mutateSettings((draft) => { draft.outsideScheduleAction = value; })} />
              </SettingRow>
              {settings.outsideScheduleAction === "set" && (
                <SettingRow title="Fallback status">
                  <PresenceSelect aria-label="Fallback status" className="w-56 shrink-0" availability={settings.outsideAvailability} activity={settings.outsideActivity} onChange={(pair) => mutateSettings((draft) => { draft.outsideAvailability = pair.availability; draft.outsideActivity = pair.activity; })} />
                </SettingRow>
              )}
              <SwitchRow title="Show message to people who message you" note="Ticks the Teams option that shows your status message to anyone who messages or mentions you." checked={settings.showMessageWhenMessaged} onChange={(value) => mutateSettings((draft) => { draft.showMessageWhenMessaged = value; })} />
              <SettingRow title="Time zone" note="Rules run on this clock."><Input aria-label="Time zone" className="w-56 shrink-0" value={settings.timeZone} onChange={(event) => mutateSettings((draft) => { draft.timeZone = event.target.value; })} /></SettingRow>
              <SettingRow title="Check interval" note="How often the schedule is checked and your status renewed, from 60 to 270 seconds."><NumberInput aria-label="Check interval in seconds" className="w-56 shrink-0" unit="sec" stepBy={30} min={60} max={270} value={settings.refreshSeconds} onChange={(value) => mutateSettings((draft) => { draft.refreshSeconds = value; })} /></SettingRow>
            </Panel>
          </Section>
          <div className="space-y-9">
            <Section title="This app">
              <Panel>
                <SwitchRow title="Launch at login" note="Your status only updates while the app is running. It starts hidden in the tray, and closing the window keeps it there." checked={launchAtLogin} onChange={onToggleLaunch} />
                <SettingRow title={`Version ${appVersion}`} note={updateMessage}><Button variant="outline" disabled={checkingUpdates} onClick={onCheckUpdates}>{checkingUpdates ? "Checking…" : "Check for updates"}</Button></SettingRow>
                {updateState?.status === "error" && <div className="px-5 py-4"><Notice tone="error">{updateState.message ?? "The update check failed."}</Notice></div>}
              </Panel>
            </Section>
            <Rollback busy={checkingUpdates || ["downloading", "ready", "installed"].includes(updateState?.status ?? "")} />
          </div>
        </div>
        <Section title="Activity">
          <dl className="divide-y divide-line border-y border-line">
            {activity.map(([label, value]) => <div key={label} className="flex justify-between gap-5 py-2.5"><dt className="shrink-0 text-ink-soft">{label}</dt><dd className="text-right font-medium tabular-nums">{value}</dd></div>)}
          </dl>
          {scheduler?.lastError && <Notice tone="error" className="mt-4">{scheduler.lastError}</Notice>}
        </Section>
      </div>
    </Page>
  );
}

const releaseLabel = ({ version, publishedAt }: RollbackOptions["versions"][number]) =>
  `Version ${version}${publishedAt ? `, ${new Date(publishedAt).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}` : ""}`;

/** Reinstalls an earlier release, after a second click to confirm. */
function Rollback({ busy }: { busy: boolean }) {
  const [options, setOptions] = React.useState<RollbackOptions | null>(null);
  const [selected, setSelected] = React.useState("");
  const [confirming, setConfirming] = React.useState(false);
  const [working, setWorking] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const loaded = await apiInvoke<RollbackOptions>("get_rollback_options");
      setOptions(loaded);
      setSelected(loaded.versions[0]?.version ?? "");
    } catch (reason) { setError(String(reason)); }
  }
  React.useEffect(() => { void load(); }, []);
  async function rollBack() {
    setWorking(true);
    setError(null);
    try {
      const result = await apiInvoke<UpdateCheckResult>("roll_back", { version: selected });
      if (result.status === "error") setError(result.message ?? "The earlier version could not be installed.");
    } catch (reason) { setError(String(reason)); } finally { setWorking(false); setConfirming(false); }
  }

  return (
    <Section title="Previous versions" note="Go back if an update causes problems. Your settings are kept, and automatic updates wait for a version newer than the one you left.">
      <div className="space-y-3 rounded-lg bg-surface p-5">
        {options?.heldVersion && <Notice tone="warning">You went back to an earlier version. Automatic updates resume after version {options.heldVersion}. Check for updates to return to the latest one now.</Notice>}
        {!options && !error && <p className="text-ink-faint">Looking for earlier versions…</p>}
        {options?.versions.length === 0 && <p className="text-ink-soft">There is no earlier version to go back to yet. This works for version 0.2.5 and later, or 0.2.7 and later for the portable app.</p>}
        {options && options.versions.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label="Version to go back to" className="w-60" disabled={working} value={selected} options={options.versions.map((item) => ({ value: item.version, label: releaseLabel(item) }))} onChange={(version) => { setSelected(version); setConfirming(false); }} />
            {confirming ? (
              <>
                <Button disabled={busy || working} onClick={() => void rollBack()}>{working ? "Installing…" : `Install ${selected} and restart`}</Button>
                <Button variant="quiet" disabled={working} onClick={() => setConfirming(false)}>Cancel</Button>
              </>
            ) : <Button variant="outline" disabled={busy} onClick={() => setConfirming(true)}>Go back</Button>}
          </div>
        )}
        {error && <Notice tone="error"><div className="flex flex-wrap items-center gap-x-4 gap-y-2"><span>{error}</span>{!options && <Button variant="outline" size="sm" onClick={() => void load()}>Try again</Button>}</div></Notice>}
      </div>
    </Section>
  );
}
