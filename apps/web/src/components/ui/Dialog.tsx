/**
 * Washi `Dialog` — the accessible modal/drawer primitive built on
 * `@base-ui/react` Dialog (ADR-0012 §2), ready for `DeferredAuthDrawer` and
 * in-place Settings. Focus management, Escape dismissal and the modal focus
 * trap are Base UI's contract; this file owns only the Kyoto washi posture:
 * flat paper, hairline border, mobile bottom-sheet that becomes a centred
 * modal at the `md` fold. Enter/exit read the asymmetric motion tokens and
 * collapse to nothing under `prefers-reduced-motion`.
 *
 * The scrim consumes the repo's shared semantic `--color-overlay` token
 * (registered in `globals.css` as `bg-overlay`): the v4 token layer has no
 * scrim entry, and hardcoding a black alpha here would break the token law.
 */

import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import "./ui.css";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

export type DialogProps = Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Accessible name of the dialog — always visible as its heading. */
  title: string;
  description?: ReactNode;
  /** Accessible label of the built-in close control — localizable. */
  closeLabel?: string;
  /**
   * The activator element, when the dialog is user-triggered. It is
   * rendered inside this component's ONE `Dialog.Root` — a trigger living
   * outside the root throws Base UI error #79 and never opens anything, so
   * the API shape makes that mistake unrepresentable: there is no exported
   * standalone trigger part to misplace. Pass a `<Button>` or any element;
   * press handling is Base UI's.
   */
  trigger?: ReactNode;
  className?: string;
  /** Pinned footer under the scrollport — legal links and the like that must
   * stay visible no matter how long the body scrolls. */
  footer?: ReactNode;
  children: ReactNode;
}>;

export type DialogCloseProps = Readonly<{ children: ReactNode; className?: string }>;

const BACKDROP_CLASSES =
  "fixed inset-0 z-40 bg-overlay transition-opacity duration-[var(--v4-motion-exit)] data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-reduce:transition-none";

/* Bottom sheet on the small fold, centred modal at `md` and up — one popup,
 * two postures, chosen by width so the same dialog serves field and desk.
 * The popup is a flex column bounded by `max-h-[85dvh]`: the header row
 * (title, description, close) stays pinned while the content body below it
 * owns the scrollport, so a long dialog never slices a control against the
 * clipping edge — the body scrolls inside a clean rounded sheet. */
const POPUP_BASE =
  "fixed bottom-0 inset-x-0 z-50 flex max-h-[85dvh] flex-col border border-hairline bg-surface p-5 text-ink md:p-4 rounded-t-2xl shadow-none transition-opacity duration-[var(--v4-motion-enter)] data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 motion-reduce:transition-none md:bottom-auto md:left-1/2 md:right-auto md:top-1/2 md:w-[min(32rem,calc(100vw-2rem))] md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-2xl";

export function DialogClose({ children, className }: DialogCloseProps) {
  return <BaseDialog.Close className={className}>{children}</BaseDialog.Close>;
}

function Trigger({ node }: Readonly<{ node: ReactNode | undefined }>) {
  if (node === undefined) return null;
  return <BaseDialog.Trigger render={node as React.ReactElement} />;
}

function CloseButton({ label }: Readonly<{ label: string }>) {
  return (
    <BaseDialog.Close aria-label={label} className="ui-tap-icon v4-focus-ring absolute right-2 top-2 flex items-center justify-center rounded-full text-ink-secondary active:bg-surface-subtle">
      <span aria-hidden="true">×</span>
    </BaseDialog.Close>
  );
}

function Description({ children }: Readonly<{ children: ReactNode }>) {
  if (children === undefined) return null;
  return <BaseDialog.Description className="mt-1 text-caption text-ink-secondary">{children}</BaseDialog.Description>;
}

function PopupBody({ title, description, closeLabel, className, footer, children }: Readonly<{ title: string; description?: ReactNode; closeLabel: string; className?: string; footer?: ReactNode; children: ReactNode }>) {
  const heading = <BaseDialog.Title className="text-prose font-semibold text-ink">{title}</BaseDialog.Title>;
  const footerRow = footer === undefined ? null : <div className="mt-2 shrink-0 border-t border-hairline pt-2">{footer}</div>;
  return (
    <BaseDialog.Popup className={cn(POPUP_BASE, className)}>
      <div className="shrink-0">{heading}<Description>{description}</Description><CloseButton label={closeLabel} /></div><div className="mt-2 min-h-0 overflow-y-auto">{children}</div>{footerRow}
    </BaseDialog.Popup>
  );
}

export function Dialog({ open, onOpenChange, title, description, closeLabel = "閉じる", trigger, className, footer, children }: DialogProps) {
  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => { onOpenChange(next); }}>
      <Trigger node={trigger} />
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className={BACKDROP_CLASSES} /><PopupBody title={title} description={description} closeLabel={closeLabel} className={className} footer={footer}>{children}</PopupBody>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}
