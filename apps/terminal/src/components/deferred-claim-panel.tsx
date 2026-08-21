/**
 * A wallet's unpaid deferred claim, read from the clearing house.
 *
 * When a position settles a payout the vault has no cash to fund, the clearing
 * house books it as a deferred claim (MidnatClearingHouse §13.9): a realized
 * debt of the vault, senior to LP equity, collectable with claimDeferredPayout()
 * once cash returns. This panel surfaces that debt in the wallet's own money
 * view and, when the vault genuinely has cash to draw on, offers a collect
 * action through the same simulate-then-sign pipeline as every other write.
 *
 * When nothing is owed it renders nothing at all -- no empty state, no noise.
 */
import { claimIntent, type WriteIntent } from '@midnat/protocol-client';
import { Loader2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useAccountChain, useProtocolChain } from '@/lib/chain/queries';
import { useProtocolWrite } from '@/lib/chain/write';
import { claimDisplay } from '@/lib/deferred-claim';
import { fmtUsd } from '@/lib/format';
import { useSession } from '@/lib/session';
import { explorerTxUrl } from '@/lib/wallet/chain';
import { e6ToUsd } from '@midnat/protocol-math';

const fmtE6 = (v: bigint): string => fmtUsd(e6ToUsd(v));

export function DeferredClaimPanel() {
  const { address, wrongNetwork } = useSession();
  const accountQ = useAccountChain(address);
  const protocolQ = useProtocolChain();
  const write = useProtocolWrite();
  const [lastHash, setLastHash] = useState<string | null>(null);

  const account = accountQ.data ?? null;
  const vault = protocolQ.data?.vault ?? null;

  // Collectability follows the contract's own preconditions: a halt refuses
  // every claim before cash is consulted, and payability is then judged on the
  // cash the vault physically holds -- what _processClaims pays from -- not on
  // free liquidity, which reserves the whole claim queue and the backing for
  // open interest and so reads zero in states where a collect would still move
  // money. When the protocol read is absent both facts are unknown, and the
  // law says unknown rather than inventing either one.
  const protocol = protocolQ.data ?? null;
  const display = claimDisplay(account?.unpaidClaimE6 ?? 0n, {
    vaultCashE6: vault ? vault.cashE6 : null,
    globalMode: protocol ? protocol.globalMode : null,
  });

  // Nothing owed: render nothing. No empty state, no "you have no claims".
  if (display.status === 'hidden') return null;

  const payable = display.status === 'payable';
  const statusLabel = {
    payable: 'Ready to collect',
    'awaiting-cash': 'Awaiting vault cash',
    halted: 'Protocol halted',
    unknown: 'Collectability unknown',
    hidden: '',
  }[display.status];
  const statusCopy = {
    payable:
      'Older claims are paid first, so a single collect may pay part of this now and leave the rest until more cash returns.',
    'awaiting-cash':
      'The vault holds no cash for claims right now, so it cannot be collected yet. Recovery waits for cash to return to the vault; this reads live from the contract.',
    halted:
      'The protocol is halted, so the contract refuses every claim until it resumes, including this one, whatever the vault holds. The debt stands and keeps its seniority.',
    unknown:
      'The protocol state could not be read just now, so whether this can be collected is unknown. The claim itself is recorded on chain and is not affected.',
    hidden: '',
  }[display.status];
  const canSubmit = !!address && !wrongNetwork && payable && !write.running;

  async function collect() {
    if (!canSubmit) return;
    setLastHash(null);
    const intents: WriteIntent[] = [claimIntent()];
    const result = await write.run(intents, { actionLabel: 'Collect' });
    // Raised the acknowledgement instead: no hash, no error, no state change.
    if (result.blocked) return;
    if (result.hashes.length > 0) setLastHash(result.hashes[result.hashes.length - 1]!);
  }

  const activeStep = write.steps[write.activeIndex] ?? null;
  const pendingLabel =
    write.running && activeStep
      ? activeStep.phase === 'SIGNING'
        ? `Confirm in your wallet: ${activeStep.intent.label}`
        : `${activeStep.intent.label}: waiting for the chain`
      : null;

  return (
    <Card className="panel-card mt-6 p-5 md:mt-8 md:p-6" data-testid="panel-deferred-claim">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Deferred payout owed
          </p>
          <p
            data-testid="text-deferred-claim-amount"
            className="mt-1.5 font-mono text-[26px] font-semibold leading-none tabular-nums lg:text-[28px]"
          >
            {fmtE6(display.amountE6)}
          </p>
          <p className="mt-2.5 max-w-lg text-[13px] leading-relaxed text-muted-foreground">
            A payout that settled in your favour when the vault had no cash to
            fund it. It is a senior claim on the vault, paid before LP equity
            and ahead of later settlements. {statusCopy}
          </p>
        </div>
        <span
          data-testid="status-deferred-claim"
          className="shrink-0 rounded-md border border-border/70 bg-muted/40 px-2 py-1 font-sans text-[10px] font-semibold uppercase tracking-[0.1em] text-muted-foreground"
        >
          {statusLabel}
        </span>
      </div>

      <div className="mt-4 space-y-2">
        {pendingLabel && (
          <p
            data-testid="text-deferred-claim-pending"
            className="flex items-center gap-2 text-[12px] text-muted-foreground"
          >
            <Loader2 className="size-3.5 animate-spin" aria-hidden />
            {pendingLabel}
          </p>
        )}
        {!write.running && write.unknown && (
          <p
            data-testid="text-deferred-claim-unknown"
            className="text-[12px] leading-relaxed text-foreground/80"
          >
            Your transaction was submitted but the chain has not reported its
            outcome yet. Check your wallet activity before trying again.
          </p>
        )}
        {!write.running && !write.unknown && write.error && (
          <p
            data-testid="text-deferred-claim-error"
            className="text-[12px] leading-relaxed text-foreground/80"
          >
            <span className="font-semibold">{write.error.title}.</span> {write.error.message}
          </p>
        )}
        {!write.running && !write.error && write.done && (
          <p
            data-testid="text-deferred-claim-done"
            className="text-[12px] leading-relaxed text-muted-foreground"
          >
            Settled on chain.
            {lastHash && (
              <>
                {' '}
                <a
                  href={explorerTxUrl(lastHash)}
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-2 hover:text-foreground"
                >
                  View transaction
                </a>
              </>
            )}
          </p>
        )}
      </div>

      {payable && (
        <Button
          type="button"
          data-testid="button-deferred-claim-collect"
          className="mt-4 w-full sm:w-auto"
          disabled={!canSubmit}
          onClick={() => void collect()}
        >
          {write.running ? <Loader2 className="size-4 animate-spin" aria-hidden /> : 'Collect payout'}
        </Button>
      )}
    </Card>
  );
}
