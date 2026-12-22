import * as React from "react";
import { Check, Copy, ExternalLink, UserRound } from "lucide-react";
import { apiInvoke, openExternal } from "../lib/tauri";
import type { AppSettings, Dashboard, DeviceLoginInfo } from "../lib/types";
import { cn, formatDateTime, formatTime } from "../lib/utils";
import { DrawnCheck, Page, Panel, Section, SwitchRow } from "../components/layout";
import { Button } from "../components/ui/button";
import { Field } from "../components/ui/field";
import { Input } from "../components/ui/input";

type MutateSettings = (update: (draft: AppSettings) => void) => void;
const onWindows = /windows/i.test(navigator.userAgent);

export function accountName(dashboard: Dashboard | null) {
  return dashboard?.profile?.displayName || dashboard?.profile?.userPrincipalName || dashboard?.auth.userLabel || "Microsoft account";
}

export function BackendPicker({ settings, mutateSettings }: { settings: AppSettings; mutateSettings: MutateSettings }) {
  const options: Array<{ id: AppSettings["presenceBackend"]; title: string; detail: string }> = [
    { id: "teamsApp", title: "Teams app on this PC", detail: onWindows ? "No sign-in. Picks your status in the Teams app you already use." : "No sign-in. Available on Windows only." },
    { id: "graph", title: "Microsoft Graph", detail: "Sign in with a work or school account. Your IT team may need to approve it." },
  ];
  return (
    <div role="radiogroup" aria-label="How your status is set" className="grid gap-2.5 sm:grid-cols-2">
      {options.map((option) => {
        const selected = settings.presenceBackend === option.id;
        return (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={option.id === "teamsApp" && !onWindows && !selected}
            onClick={() => mutateSettings((draft) => { draft.presenceBackend = option.id; })}
            className={cn("flex gap-3 rounded-lg border-2 bg-surface p-4 text-left transition-[border-color,transform] duration-150 active:scale-[.985] disabled:pointer-events-none disabled:opacity-55", selected ? "border-accent" : "border-transparent hover:border-line")}
          >
            <span className={cn("mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-full border-2 transition-colors", selected ? "border-accent bg-accent text-surface" : "border-ink-faint/50")}><Check className={cn("size-3 transition-transform duration-300 ease-spring", !selected && "scale-0")} strokeWidth={3.5} /></span>
            <span><span className="block font-semibold">{option.title}</span><span className="mt-0.5 block text-xs text-ink-soft">{option.detail}</span></span>
          </button>
        );
      })}
    </div>
  );
}

export function TeamsAppNotes() {
  return (
    <ul className="list-disc space-y-1.5 pl-5 text-ink-soft marker:text-ink-faint">
      <li>Keep the Teams window open or minimized, not closed to the tray.</li>
      <li>Set Teams to English.</li>
      <li>The Teams profile menu opens briefly at each scheduled change.</li>
      <li>Status messages stay until the next scheduled change updates or clears them.</li>
      <li>Teams can still show you as Away when your PC is idle or locked.</li>
    </ul>
  );
}

export function DeviceCode({ login, onCancel, onCopyFailed }: { login: DeviceLoginInfo; onCancel: () => void; onCopyFailed: () => void }) {
  const [copied, setCopied] = React.useState(false);
  function copy() {
    navigator.clipboard.writeText(login.userCode).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1800); }).catch(onCopyFailed);
  }
  return (
    <div className="rise rounded-lg bg-surface p-5">
      <p className="text-ink-soft">Enter this code on the Microsoft page that just opened. It expires at {formatTime(login.expiresAt)}.</p>
      <button type="button" onClick={copy} aria-label={`Copy device code ${login.userCode}`} className={cn("my-4 flex w-full items-center justify-between gap-4 rounded-md border-2 border-dashed px-5 py-4 text-left transition-[background-color,border-color,transform] duration-150 active:scale-[.985]", copied ? "border-available bg-available/10" : "border-line hover:border-ink-faint")}>
        <span className="type-wide text-[2rem] font-semibold leading-none tracking-[.08em] tabular-nums">{login.userCode}</span>
        <span className="flex items-center gap-1.5 text-sm font-medium text-ink-soft">{copied ? <><DrawnCheck className="size-4 text-available-ink" />Copied</> : <><Copy className="size-4" />Copy</>}</span>
      </button>
      <div className="flex gap-2">
        <Button className="fx-out" onClick={() => void openExternal(login.verificationUri)}><ExternalLink />Open Microsoft page</Button>
        <Button variant="quiet" onClick={() => { onCancel(); void apiInvoke("cancel_device_login"); }}>Cancel sign-in</Button>
      </div>
    </div>
  );
}

export function AccountSummary({ dashboard, children }: { dashboard: Dashboard | null; children?: React.ReactNode }) {
  const auth = dashboard?.auth;
  const name = accountName(dashboard);
  return (
    <div className="flex flex-wrap items-center gap-4 rounded-lg bg-surface p-5">
      <span className={cn("grid size-11 shrink-0 place-items-center rounded-full text-lg font-semibold", auth?.signedIn ? "bg-ink text-ink-inverse" : "bg-sunken text-ink-faint")}>{auth?.signedIn ? name.charAt(0).toUpperCase() : <UserRound className="size-5" />}</span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-base font-semibold">{auth?.signedIn ? name : auth?.pendingDeviceLogin ? "Waiting for you to finish signing in" : "No account connected"}</div>
        <div className="mt-0.5 text-xs text-ink-soft">
          {auth?.signedIn ? `Connected${auth.usesBuiltinClient ? "" : " through your own app registration"}.${auth.expiresAt ? ` Access renews ${formatDateTime(auth.expiresAt)}.` : ""}` : "Only asks to read your profile and to read and set your presence."}
        </div>
      </div>
      {children}
    </div>
  );
}

export function Connection({ settings, dashboard, mutateSettings, deviceLogin, setDeviceLogin, useBuiltinClient, setUseBuiltinClient, onSignIn, onSignOut, notify }: {
  settings: AppSettings;
  dashboard: Dashboard | null;
  mutateSettings: MutateSettings;
  deviceLogin: DeviceLoginInfo | null;
  setDeviceLogin: (login: null) => void;
  useBuiltinClient: boolean;
  setUseBuiltinClient: (value: boolean) => void;
  onSignIn: () => void;
  onSignOut: () => void;
  notify: (message: string, kind?: "success" | "error" | "neutral") => void;
}) {
  const auth = dashboard?.auth;
  const usesTeamsApp = settings.presenceBackend === "teamsApp";
  return (
    <Page title="Connection" intro="Choose how this app reaches your Teams status.">
      <div className="grid items-start gap-x-2.5 gap-y-9 broad:grid-cols-2">
        <div className="broad:col-span-2"><BackendPicker settings={settings} mutateSettings={mutateSettings} /></div>
        {usesTeamsApp ? (
          <Section title="Using the Teams app" note="No account is connected here, and this app never reads your Teams credentials."><div className="rounded-lg bg-surface p-5"><TeamsAppNotes /></div></Section>
        ) : (
          <>
            <Section title="Microsoft account">
              <div className="space-y-2.5">
                <AccountSummary dashboard={dashboard}>
                  {auth?.signedIn && <Button variant="outline" onClick={onSignOut}>Sign out</Button>}
                  <Button variant={auth?.signedIn ? "outline" : "primary"} disabled={auth?.pendingDeviceLogin} onClick={onSignIn}>{auth?.signedIn ? "Sign in again" : "Sign in"}</Button>
                </AccountSummary>
                {deviceLogin && <DeviceCode login={deviceLogin} onCancel={() => setDeviceLogin(null)} onCopyFailed={() => notify("Could not copy the code. Select it and copy it yourself.", "error")} />}
              </div>
            </Section>
            <Section title="App registration" note="Most people can leave this alone. Some organizations require their own registration in Microsoft Entra.">
              <Panel>
                <SwitchRow title="Use built-in public client" note="Turn off to enter your own application ID." checked={useBuiltinClient} onChange={(value) => { setUseBuiltinClient(value); mutateSettings((draft) => { draft.clientId = value ? null : ""; }); }} />
                <div className="grid gap-4 px-5 py-4 sm:grid-cols-2">
                  {!useBuiltinClient && <Field label="Application (client) ID"><Input value={settings.clientId ?? ""} onChange={(event) => mutateSettings((draft) => { draft.clientId = event.target.value; })} placeholder="00000000-0000-0000-0000-000000000000" /></Field>}
                  <Field label="Tenant"><Input value={settings.tenantId} onChange={(event) => mutateSettings((draft) => { draft.tenantId = event.target.value; })} placeholder="organizations" /></Field>
                </div>
              </Panel>
            </Section>
          </>
        )}
      </div>
    </Page>
  );
}
