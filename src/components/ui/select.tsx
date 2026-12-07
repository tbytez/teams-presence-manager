import * as React from "react";
import { cn } from "../../lib/utils";
export const NativeSelect=React.forwardRef<HTMLSelectElement,React.SelectHTMLAttributes<HTMLSelectElement>>(({className,...props},ref)=><select ref={ref} className={cn("flex h-8 w-full rounded-md border border-input bg-zinc-950/70 px-2.5 py-1 text-sm text-zinc-100 shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",className)} {...props}/>);NativeSelect.displayName="NativeSelect";
