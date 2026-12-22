import * as React from "react";
import { Minus, Plus } from "lucide-react";
import { tick } from "../../lib/motion";
import { cn } from "../../lib/utils";
import { useFieldId } from "./field";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, id, ...props }, ref) => {
  const fieldId = useFieldId();
  return <input ref={ref} id={id ?? fieldId} className={cn("control", className)} {...props} />;
});
Input.displayName = "Input";

interface NumberInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "min" | "max"> {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  /** Shown after the number, e.g. "min". */
  unit?: string;
  /** Adds minus and plus buttons that move by this amount. */
  stepBy?: number;
}

/** Number entry that lets you type freely and only reports values that parse. */
export function NumberInput({ value, onChange, min, max, unit, stepBy, className, onFocus, onBlur, "aria-label": ariaLabel, ...props }: NumberInputProps) {
  const [draft, setDraft] = React.useState<string | null>(null);
  const field = React.useRef<HTMLInputElement>(null);
  const clamp = (next: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next));
  const input = (
    <input
      {...props}
      ref={field}
      id={useFieldId()}
      type="number"
      min={min}
      max={max}
      aria-label={ariaLabel}
      value={draft ?? String(value)}
      onFocus={(event) => { setDraft(String(value)); event.target.select(); onFocus?.(event); }}
      onChange={(event) => {
        setDraft(event.target.value);
        const raw = event.target.value.trim();
        if (raw !== "" && !Number.isNaN(Number(raw))) onChange(Number(raw));
      }}
      onBlur={(event) => {
        setDraft(null);
        if (value !== clamp(value)) onChange(clamp(value));
        onBlur?.(event);
      }}
      className={cn("h-full bg-transparent text-inherit tabular-nums outline-none", stepBy ? "text-center" : "min-w-0 flex-1")}
      // Between the buttons the field is exactly as wide as its number, so a sign or third digit is never cut off.
      style={stepBy ? { width: `calc(${Math.max(1, (draft ?? String(value)).length)}ch + 4px)` } : undefined}
    />
  );
  const step = (direction: 1 | -1) => (
    <button
      type="button"
      tabIndex={-1}
      aria-label={`${direction > 0 ? "Increase" : "Decrease"}${ariaLabel ? ` ${ariaLabel.toLowerCase()}` : ""}`}
      disabled={direction > 0 ? value >= (max ?? Infinity) : value <= (min ?? -Infinity)}
      onClick={() => { onChange(clamp(value + direction * (stepBy ?? 1))); tick(field.current, direction); }}
      className="grid h-full w-8 shrink-0 place-items-center text-ink-faint transition-[color,transform] duration-150 hover:text-ink active:scale-75 disabled:opacity-30"
    >
      {direction > 0 ? <Plus className="size-3.5" /> : <Minus className="size-3.5" />}
    </button>
  );
  return (
    <div className={cn("control flex items-center focus-within:border-transparent focus-within:outline focus-within:outline-2 focus-within:-outline-offset-1 focus-within:outline-accent", stepBy ? "px-0" : "gap-1", className)}>
      {stepBy ? (
        <>
          {step(-1)}
          <label className="flex h-full min-w-0 flex-1 cursor-text items-center justify-center gap-0.5">{input}{unit && <span className="shrink-0 text-ink-faint">{unit}</span>}</label>
          {step(1)}
        </>
      ) : <>{input}{unit && <span className="shrink-0 text-ink-faint">{unit}</span>}</>}
    </div>
  );
}
