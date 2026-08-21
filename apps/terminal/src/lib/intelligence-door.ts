/**
 * Global entry registration for the MIDNAT orb (V3 closure §43-§47).
 *
 * The orb in the app header is a door, not a chat app: it opens the
 * Intelligence Inspector of whichever page currently hosts one, with that
 * page's inferred context. Pages register themselves as the door owner on
 * mount; while no owner exists (markets list, vault, ...) the orb simply
 * does not render. A tiny external store keeps this out of React context
 * so registration never re-renders the page tree.
 */
import { useSyncExternalStore } from 'react';
import type { AskMode } from '@/lib/ask-context';

export interface IntelligenceDoor {
  /**
   * Open the Inspector. Mode omitted means "infer": the owner opens the
   * mode that matches what the user is looking at (§44) and focuses the
   * composer.
   */
  open: (mode?: AskMode) => void;
  /**
   * The market whose deterministic change history the orb may badge from
   * (§46). Omitted on pages with no single subject, which leaves the orb
   * silent rather than badging something the user is not looking at.
   */
  symbol?: string;
}

let owner: IntelligenceDoor | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/**
 * Affordance policy (V3 UX Repair §2, §7). There is ONE Intelligence system,
 * so the UI must never present the global orb next to a page's own always-
 * visible, market-level entry: on trade desktop that was orb + rail + order
 * card, three copies of the same product competing equally.
 *
 * The policy is declared by the entry itself rather than by page identity or
 * a width breakpoint, so it stays true by construction: the trade rail is not
 * mounted on compact (TradeCompact has no rail) or on portfolio and vault, and
 * on exactly those surfaces the orb reappears with no extra rule to maintain.
 * Counted, not boolean, so overlapping mounts during a route transition cannot
 * strand the orb hidden.
 */
let primaryEntries = 0;

/** Declare a visible, page-owned Intelligence entry; returns the cleanup. */
export function registerPrimaryIntelligenceEntry(): () => void {
  primaryEntries += 1;
  emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    primaryEntries -= 1;
    emit();
  };
}

/**
 * Non-hook read of the same snapshot the orb subscribes to. Exported so the
 * affordance policy can be tested as logic rather than through a rendered
 * tree -- this suite is deliberately React-free.
 */
export function hasPrimaryIntelligenceEntry(): boolean {
  return primaryEntries > 0;
}

function getPrimarySnapshot(): boolean {
  return hasPrimaryIntelligenceEntry();
}

/** True while a page renders its own primary Intelligence entry. */
export function useHasPrimaryIntelligenceEntry(): boolean {
  return useSyncExternalStore(subscribe, getPrimarySnapshot);
}

/** Register the page's door; returns the unregister cleanup. */
export function registerIntelligenceDoor(door: IntelligenceDoor): () => void {
  owner = door;
  emit();
  return () => {
    if (owner === door) {
      owner = null;
      emit();
    }
  };
}

function subscribe(callback: () => void): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

function getSnapshot(): IntelligenceDoor | null {
  return owner;
}

/** The current door, or null when no page hosts an Inspector. */
export function useIntelligenceDoor(): IntelligenceDoor | null {
  return useSyncExternalStore(subscribe, getSnapshot);
}
