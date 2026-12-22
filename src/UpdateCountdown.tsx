import { useEffect, useState } from "react";
import { Button } from "./components/ui/button";
import { apiInvoke, listenEvent } from "./lib/tauri";

/** The whole content of the small window shown before an update restarts the app. */
export default function UpdateCountdown() {
  const [countdown, setCountdown] = useState<{ version: string; secondsLeft: number } | null>(null);
  const [answered, setAnswered] = useState(false);
  useEffect(() => {
    let alive = true;
    let stop: (() => void) | undefined;
    void listenEvent<{ version: string; secondsLeft: number }>("update-countdown", event => setCountdown(event.payload)).then(fn => { if (alive) stop = fn; else fn(); });
    return () => { alive = false; stop?.(); };
  }, []);
  function answer(restart: boolean) {
    setAnswered(true);
    void apiInvoke("answer_update_restart", { restart });
  }
  return <div className="flex h-full flex-col justify-between border border-zinc-700 bg-zinc-950 p-4">
    <div>
      <div className="text-sm font-medium">Teams Presence Manager {countdown ? `v${countdown.version}` : "update"} is ready</div>
      <div className="mt-1 text-xs text-zinc-400" role="timer">{countdown ? `Restarting in ${countdown.secondsLeft} seconds to update.` : "Restarting soon to update."} If you stop it, you will be asked again the next time the app starts.</div>
    </div>
    <div className="flex justify-end gap-2">
      <Button variant="secondary" size="sm" disabled={answered} onClick={() => answer(false)}>Stop</Button>
      <Button size="sm" disabled={answered} onClick={() => answer(true)}>Restart now</Button>
    </div>
  </div>;
}
