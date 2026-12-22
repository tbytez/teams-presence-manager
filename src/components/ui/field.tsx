import * as React from "react";
import { cn } from "../../lib/utils";

const FieldId = React.createContext<string | undefined>(undefined);
/** The id a control inside a <Field> should carry so the visible label names it. */
export function useFieldId() { return React.useContext(FieldId); }

export function Field({ label, hint, children, className }: { label: string; hint?: React.ReactNode; children: React.ReactNode; className?: string }) {
  const id = React.useId();
  return (
    <div className={cn("min-w-0", className)}>
      <label htmlFor={id} className="mb-1.5 block text-xs font-medium text-ink-soft">{label}</label>
      <FieldId.Provider value={id}>{children}</FieldId.Provider>
      {hint && <p className="mt-1.5 text-xs text-ink-faint">{hint}</p>}
    </div>
  );
}
