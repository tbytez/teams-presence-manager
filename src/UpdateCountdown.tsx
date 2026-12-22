import { useEffect, useState } from "react";
import { Logo } from "./components/logo";
import { Button } from "./components/ui/button";
import { apiInvoke, listenEvent } from "./lib/tauri";

/** Matches SECONDS in src-tauri/src/countdown.rs. */
const TOTAL_SECONDS = 60;

/** The whole content of the small window shown before an update restarts the app. */
export default function UpdateCountdown() {
  const [countdown, setCountdown] = useState<{ version: string; secondsLeft: number } | null>(null);
  const [answered, setAnswered] = useState(false);
  useEffect(() => {
    let alive = true;
    let stop: (() => void) | undefined;
    void listenEvent<{ version: string; secondsLeft: number }>("update-countdown", (event) => setCountdown(event.payload)).then((fn) => { if (alive) stop = fn; else fn(); });
    return () => { alive = false; stop?.(); };
  }, []);
  function answer(restart: boolean) {
    setAnswered(true);
    void apiInvoke("answer_update_restart", { restart });
  }
  const elapsed = countdown ? Math.min(100, ((TOTAL_SECONDS - countdown.secondsLeft) / TOTAL_SECONDS) * 100) : 0;
  return (
    <main className="relative flex h-full flex-col justify-between overflow-hidden border border-line bg-surface p-4">
      <div className="flex gap-3">
        <Logo className="size-9" />
        <div className="min-w-0">
          <h1 className="font-semibold">{countdown ? `Version ${countdown.version}` : "An update"} is ready</h1>
          <p className="mt-0.5 text-xs text-ink-soft"><span role="timer" className="tabular-nums">{countdown ? `Restarting in ${countdown.secondsLeft} seconds to update.` : "Restarting soon to update."}</span> If you stop it, you will be asked again the next time the app starts.</p>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" disabled={answered} onClick={() => answer(false)}>Stop</Button>
        <Button size="sm" disabled={answered} onClick={() => answer(true)}>Restart now</Button>
      </div>
      {/* The minute that is left, as light running along the horizon. */}
      <div aria-hidden className="absolute inset-x-0 bottom-0 h-[3px] bg-line"><div className="h-full origin-left bg-accent transition-transform duration-1000 ease-linear" style={{ transform: `scaleX(${elapsed / 100})` }} /></div>
    </main>
  );
}
