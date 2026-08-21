/**
 * ORDER DRAFT -- the human-in-the-loop review boundary (directive §11-§13, §56).
 *
 * Adapted from Beautiful UI's Approval Card, which is the right *shape* for
 * "the system prepared something, a human decides". What was taken is the
 * interaction principle: state the proposal as reviewable fields, then offer a
 * symmetric accept/dismiss pair. What was deliberately not taken is its
 * semantics -- an Approval Card approves an action, and this approves nothing.
 *
 * Three laws hold here:
 *
 * 1. APPLY IS NOT EXECUTE (§12). "Apply to ticket" populates the normal order
 *    ticket and stops. Reference validation, leverage policy, execution quote,
 *    capacity, Review and the explicit user confirmation all still happen
 *    afterwards, unchanged.
 * 2. NO RECOMMENDATION LANGUAGE (§13). MIDNAT translated a request into a
 *    draft; it did not advise the trade. No confidence, no "recommended", no
 *    "accept". The caption says where the draft came from and nothing more.
 * 3. NO ARITHMETIC (§33). Every figure is rendered from the server payload.
 *    Notional in particular is computed by the engine, not by multiplying
 *    collateral by leverage in the view.
 */
import { useState } from 'react';
import type { AskAnswer } from '@midnat/api-client-react';
import { KV, SectionLabel } from '@/components/intelligence/bits';
import { fmtPrice, fmtUsd } from '@/lib/format';

type OrderIntent = NonNullable<AskAnswer['orderIntent']>;

// The rows below are also emitted as facts by the server. lib/draft-facts.ts
// owns the rule that hides them from the fact list so they do not render twice.

export function OrderDraft({
  intent,
  onApply,
}: {
  intent: OrderIntent;
  onApply: () => void;
}) {
  const [discarded, setDiscarded] = useState(false);

  if (discarded) {
    return (
      <p className="text-[11px] text-muted-foreground" data-testid="text-draft-discarded">
        Draft discarded. Ask again to build a new one.
      </p>
    );
  }

  return (
    <div
      className="space-y-2 rounded-md border border-border/60 bg-surface/50 p-2.5"
      data-testid="panel-order-draft"
    >
      <div className="flex items-baseline justify-between gap-3">
        <SectionLabel>Order draft</SectionLabel>
        <span className="font-mono text-[11px] tabular-nums">
          {intent.symbol}
          <span aria-hidden className="mx-1 text-muted-foreground/50">·</span>
          <span className={intent.side === 'LONG' ? 'text-long' : 'text-short'}>
            {intent.side}
          </span>
        </span>
      </div>

      <div className="space-y-1">
        <KV label="Collateral" value={fmtUsd(intent.collateralUsd)} testId="text-draft-collateral" />
        <KV label="Leverage" value={`${intent.leverage}x`} testId="text-draft-leverage" />
        <KV label="Notional" value={fmtUsd(intent.notionalUsd)} testId="text-draft-notional" />
        {intent.orderType === 'LIMIT' && intent.limitPrice !== undefined ? (
          <KV label="Limit price" value={fmtPrice(intent.limitPrice)} testId="text-draft-limit" />
        ) : null}
      </div>

      <p className="intel-prose-sm text-muted-foreground">
        Drafted from your request. Applying fills the ticket. You still review it and submit it yourself.
      </p>

      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          data-testid="button-discard-draft"
          onClick={() => setDiscarded(true)}
          className="hover-elevate rounded-md border border-border/60 px-2.5 py-1 text-xs text-muted-foreground"
        >
          Discard
        </button>
        <button
          type="button"
          data-testid="button-apply-to-ticket"
          onClick={onApply}
          className="hover-elevate rounded-md border border-border/70 px-2.5 py-1 text-xs font-medium"
        >
          Apply to ticket
        </button>
      </div>
    </div>
  );
}
