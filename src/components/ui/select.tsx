import * as React from "react";
import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "../../lib/utils";
import { useFieldId } from "./field";

export interface SelectOption { value: string; label: string; icon?: React.ReactNode }

export function Select({ value, options, onChange, className, disabled, ...props }: { value: string; options: SelectOption[]; onChange: (value: string) => void; className?: string; disabled?: boolean; "aria-label"?: string }) {
  const id = useFieldId();
  return (
    <SelectPrimitive.Root value={value} onValueChange={onChange} disabled={disabled}>
      <SelectPrimitive.Trigger id={id} className={cn("group control flex items-center justify-between gap-2 text-left [&>span:first-child]:min-w-0 [&>span:first-child]:truncate", className)} {...props}>
        <SelectPrimitive.Value />
        <SelectPrimitive.Icon asChild><ChevronDown className="size-4 shrink-0 text-ink-faint transition-transform duration-200 group-data-[state=open]:rotate-180" /></SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content position="popper" sideOffset={6} collisionPadding={12} className="menu-pop z-[70] max-h-[--radix-select-content-available-height] min-w-[max(12rem,var(--radix-select-trigger-width))] overflow-y-auto rounded-lg border border-line bg-surface p-1 text-ink shadow-[var(--lift)]">
          <SelectPrimitive.Viewport>
            {options.map((option) => (
              <SelectPrimitive.Item key={option.value} value={option.value} className="relative flex cursor-default select-none items-center rounded-md py-2 pl-2.5 pr-9 text-sm outline-none data-[highlighted]:bg-sunken">
                <SelectPrimitive.ItemText><span className="flex items-center gap-2.5">{option.icon}<span className="truncate">{option.label}</span></span></SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className="absolute right-2.5"><Check className="size-4 text-accent-ink" /></SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
