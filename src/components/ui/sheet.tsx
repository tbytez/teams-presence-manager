import * as React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { Button } from "./button";

/** A panel that slides in from the right for focused editing. */
export function Sheet({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="sheet-scrim fixed inset-0 z-50" />
        <Dialog.Content aria-describedby={undefined} className="sheet-panel fixed inset-y-0 right-0 z-50 flex w-full max-w-[460px] flex-col border-l border-transparent bg-canvas shadow-[var(--lift)] outline-none dark:border-line">
          <header className="flex items-center justify-between px-6 pb-4 pt-6">
            <Dialog.Title className="text-xl font-semibold">{title}</Dialog.Title>
            <Dialog.Close asChild><Button variant="quiet" size="icon" aria-label="Close" className="fx-turn"><X /></Button></Dialog.Close>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">{children}</div>
          <footer className="border-t border-line bg-surface px-6 py-4">{footer}</footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
