/**
 * One panel shell for the privacy and legal surfaces.
 *
 * Compact gets a native sheet with the established back-to-dismiss law
 * (DESIGN-MOBILE.md V2), wider viewports get a centred dialog. Both scroll
 * their body and keep the footer reachable, because these panels carry more
 * reading than a normal control surface and a footer that scrolls off is a
 * footer a phone user cannot reach.
 *
 * It is presentation only. It knows nothing about consent or acknowledgement,
 * which stay independent systems that merely happen to look alike.
 */
import { type ReactNode } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { Drawer, DrawerContent, DrawerTitle } from '@/components/ui/drawer';
import { useSheetBackClose } from '@/lib/use-sheet-back-close';
import { useWindowClass } from '@/lib/use-window-class';
import { cn } from '@/lib/utils';

export interface ResponsivePanelProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description?: string;
  readonly testId: string;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
  readonly wide?: boolean;
  /**
   * 'dialog' forces the centred dialog at every width. Required for anything
   * that can be raised while a sheet is already open: two stacked vaul drawers
   * fight over scroll lock and background scaling, and the loser is the one
   * the trader is trying to read.
   */
  readonly variant?: 'auto' | 'dialog';
  /**
   * Places the panel on a layer above the app's sheets and drawers, which all
   * sit at z-50. Set it for a panel that can be raised while one of them is
   * already open: relying on portal order to decide what paints on top is a
   * coin flip, and losing it would hide the screen a trader must read.
   */
  readonly elevated?: boolean;
}

export function ResponsivePanel({
  open,
  onOpenChange,
  title,
  description,
  testId,
  footer,
  children,
  wide = false,
  variant = 'auto',
  elevated = false,
}: ResponsivePanelProps) {
  const compact = useWindowClass() === 'compact';
  // Back-to-dismiss is a phone law, not a drawer law: it is armed on compact
  // whichever overlay renders.
  useSheetBackClose(open && compact, () => onOpenChange(false));

  if (compact && variant === 'auto') {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent
          data-testid={testId}
          className="max-h-[92vh] px-0 pb-[env(safe-area-inset-bottom)]"
        >
          <div className="flex shrink-0 items-start gap-3 border-b border-border/60 px-4 pb-3 pt-3">
            <div className="min-w-0 flex-1">
              <DrawerTitle className="font-sans text-base font-semibold">
                {title}
              </DrawerTitle>
              {description ? (
                <p className="mt-0.5 font-sans text-xs text-muted-foreground">
                  {description}
                </p>
              ) : null}
            </div>
            <button
              type="button"
              aria-label="Close"
              data-testid={`${testId}-close`}
              onClick={() => onOpenChange(false)}
              className="hover-elevate -mr-1 grid size-9 shrink-0 place-items-center rounded-lg text-muted-foreground"
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
            {children}
          </div>
          {footer ? (
            <div className="shrink-0 border-t border-border/60 px-4 py-3">
              {footer}
            </div>
          ) : null}
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={cn(
            'glass-scrim fixed inset-0 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
            elevated ? 'z-[60]' : 'z-50',
          )}
        />
        <DialogPrimitive.Content
          data-testid={testId}
          className={cn(
            'glass-sheet fixed left-1/2 top-1/2 flex max-h-[88vh] w-[calc(100%-1.5rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-xl border sm:max-h-[85vh] sm:w-[calc(100%-2rem)]',
            elevated ? 'z-[60]' : 'z-50',
            'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
            wide ? 'max-w-3xl' : 'max-w-xl',
          )}
        >
          <div className="flex shrink-0 items-start gap-3 border-b border-border/60 px-5 py-4">
            <div className="min-w-0 flex-1">
              <DialogPrimitive.Title className="font-sans text-base font-semibold">
                {title}
              </DialogPrimitive.Title>
              {description ? (
                <DialogPrimitive.Description className="mt-0.5 font-sans text-xs text-muted-foreground">
                  {description}
                </DialogPrimitive.Description>
              ) : (
                <DialogPrimitive.Description className="sr-only">
                  {title}
                </DialogPrimitive.Description>
              )}
            </div>
            <button
              type="button"
              aria-label="Close"
              data-testid={`${testId}-close`}
              onClick={() => onOpenChange(false)}
              className="hover-elevate -mr-1 grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground"
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">
            {children}
          </div>
          {footer ? (
            <div className="shrink-0 border-t border-border/60 px-5 py-3">
              {footer}
            </div>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
