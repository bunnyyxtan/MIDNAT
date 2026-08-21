import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ExternalLink, Loader2, Wallet } from 'lucide-react';
import { e6ToUsd } from '@midnat/protocol-math';
import {
  approveIntent,
  depositIntent,
  withdrawIntent,
  tokensFromE6,
  type WriteIntent,
} from '@midnat/protocol-client';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { protocolPublicClient } from '@/lib/chain/clients';
import { useAccountChain, useProtocolChain } from '@/lib/chain/queries';
import { useProtocolWrite } from '@/lib/chain/write';
import { fmtUsd } from '@/lib/format';
import { useSession } from '@/lib/session';
import {
  acceptDecimalEdit,
  formatE6Input,
  parsePositiveE6,
} from '@/lib/decimal-input';
import {
  readUnresolvedTradingAccountTransfer,
  writeUnresolvedTradingAccountTransfer,
  type TradingAccountTransferKind,
  type UnresolvedTradingAccountTransfer,
} from '@/lib/trading-account-storage';
import { cn } from '@/lib/utils';
import { explorerTxUrl } from '@/lib/wallet/chain';

export function TradingAccountDialog({
  children,
  open: controlledOpen,
  onOpenChange,
}: {
  children?: React.ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const { address, wrongNetwork, switchNetwork } = useSession();
  const accountQ = useAccountChain(address);
  const protocolQ = useProtocolChain();
  const write = useProtocolWrite();

  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setInternalOpen(next);
    onOpenChange?.(next);
  };
  const [tab, setTab] = useState<'DEPOSIT' | 'WITHDRAW'>('DEPOSIT');
  const [amountStr, setAmountStr] = useState('');
  const [unresolved, setUnresolved] =
    useState<UnresolvedTradingAccountTransfer | null>(null);
  const [checkingUnresolved, setCheckingUnresolved] = useState(false);
  const [reconcileStatus, setReconcileStatus] = useState<{
    readonly tone: 'success' | 'error' | 'pending';
    readonly message: string;
  } | null>(null);

  useEffect(() => {
    const pending = readUnresolvedTradingAccountTransfer(address);
    setUnresolved(pending);
    setReconcileStatus(null);
    if (pending) {
      setTab(pending.tab);
      setAmountStr(formatE6Input(BigInt(pending.amountE6)));
    }
  }, [address]);

  const amountE6 = parsePositiveE6(amountStr);
  const funds = accountQ.data?.funds;
  const limitE6 =
    tab === 'DEPOSIT'
      ? funds?.walletE6 ?? null
      : funds?.availableE6 ?? null;

  const blocked = useMemo((): string | null => {
    if (wrongNetwork) return 'Switch to X Layer Testnet before moving funds.';
    // Deposits revert LaunchLocked() while the LIVE clearing house reports
    // launch disabled, so this reads useProtocolChain, not the deploy-time
    // manifest. Withdrawals are not launch-gated and stay available whatever
    // the launch state -- including while it is loading or unreadable, so
    // custody can always exit. Loading and unavailable are worded distinctly
    // from locked: an unknown launch state is never described as held.
    if (tab === 'DEPOSIT') {
      if (protocolQ.isError) {
        return 'Whether deposits are open cannot be read from the chain right now, so no deposit is sent until it can. Withdrawals stay available.';
      }
      if (!protocolQ.data) {
        return 'Checking whether deposits are open on this release\u2026 Withdrawals stay available.';
      }
      if (!protocolQ.data.launchEnabled) {
        return 'Deposits are held on this testnet release until its launch review is activated on chain. Withdrawals stay available.';
      }
    }
    if (accountQ.isError) {
      return 'Trading Account balances cannot be read from the chain right now.';
    }
    if (amountE6 !== null && limitE6 !== null && amountE6 > limitE6) {
      return tab === 'DEPOSIT'
        ? `Wallet holds ${fmtUsd(e6ToUsd(limitE6))} USD\u20ae0.`
        : `Trading Account has ${fmtUsd(e6ToUsd(limitE6))} available.`;
    }
    return null;
  }, [wrongNetwork, protocolQ.isError, protocolQ.data, accountQ.isError, amountE6, limitE6, tab]);
  // `tab` already gates the launch-locked branch above and is in these deps.

  const valid =
    !!funds &&
    amountE6 !== null &&
    blocked === null &&
    !write.running &&
    !unresolved &&
    !checkingUnresolved;

  async function submit() {
    if (!funds || !valid || amountE6 === null) return;
    setReconcileStatus(null);
    const amountTokens = tokensFromE6(amountE6);
    const intents: WriteIntent[] = [];

    if (tab === 'DEPOSIT') {
      if (funds.allowanceE6 < amountE6) {
        intents.push(approveIntent(amountTokens));
      }
      intents.push(depositIntent(amountTokens));
    } else {
      intents.push(withdrawIntent(amountE6));
    }

    const actionLabel =
      tab === 'DEPOSIT'
        ? 'Deposit to Trading Account'
        : 'Withdraw to Wallet';
    const result = await write.run(intents, { actionLabel });
    if (result.blocked) return;
    if (result.unknown) {
      const index = result.hashes.length - 1;
      const hash = result.hashes[index];
      const intent = intents[index];
      if (
        address &&
        hash &&
        intent &&
        ['APPROVE', 'DEPOSIT', 'WITHDRAW'].includes(intent.kind)
      ) {
        const pending: UnresolvedTradingAccountTransfer = {
          hash,
          kind: intent.kind as TradingAccountTransferKind,
          tab,
          amountE6: amountE6.toString(),
        };
        setUnresolved(pending);
        writeUnresolvedTradingAccountTransfer(address, pending);
      }
      return;
    }
    if (result.ok) {
      setAmountStr('');
    }
  }

  async function checkUnresolved() {
    if (!unresolved || !address || checkingUnresolved) return;
    setCheckingUnresolved(true);
    setReconcileStatus(null);
    try {
      const receipt = await protocolPublicClient().getTransactionReceipt({
        hash: unresolved.hash,
      });
      writeUnresolvedTradingAccountTransfer(address, null);
      setUnresolved(null);
      write.reset();
      await accountQ.refetch();
      if (receipt.status === 'success') {
        if (unresolved.kind === 'APPROVE') {
          setReconcileStatus({
            tone: 'success',
            message:
              'Approval confirmed. The deposit was not submitted. Review the amount, then continue when ready.',
          });
        } else {
          setAmountStr('');
          setReconcileStatus({
            tone: 'success',
            message:
              unresolved.kind === 'DEPOSIT'
                ? 'Deposit confirmed on X Layer.'
                : 'Withdrawal confirmed on X Layer.',
          });
        }
      } else {
        setReconcileStatus({
          tone: 'error',
          message:
            'The transaction reverted on X Layer, so no transfer completed. You can review and try again.',
        });
      }
    } catch {
      setReconcileStatus({
        tone: 'pending',
        message:
          'X Layer still has no final receipt. Transfers stay locked so the same movement cannot be submitted twice.',
      });
    } finally {
      setCheckingUnresolved(false);
    }
  }

  const setMax = () => {
    if (!unresolved && limitE6 !== null) {
      setAmountStr(formatE6Input(limitE6));
    }
  };

  const activeStep = write.steps[write.activeIndex] ?? null;
  const pendingLabel =
    write.running && activeStep
      ? activeStep.phase === 'SIGNING'
        ? `Confirm in Wallet: ${activeStep.intent.label}`
        : `${activeStep.intent.label}: waiting for X Layer`
      : null;

  const changeTab = (next: 'DEPOSIT' | 'WITHDRAW') => {
    if (write.running || unresolved) return;
    setTab(next);
    setAmountStr('');
    setReconcileStatus(null);
    write.reset();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && write.running) return;
        setOpen(next);
        if (!next && !unresolved) {
          setAmountStr('');
          setReconcileStatus(null);
          write.reset();
        }
      }}
    >
      <DialogTrigger asChild>
        {children || (
          <Button
            data-testid="button-open-trading-account"
            variant="outline"
            className="h-8 gap-2 px-3 text-xs font-semibold"
          >
            <Wallet className="size-3.5" aria-hidden />
            Trading Account
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle>Trading Account</DialogTitle>
          <DialogDescription>
            Funds here back your positions and resting limit orders. Vault
            deposits are separate LP liquidity.
          </DialogDescription>
        </DialogHeader>

        <div className="mt-2 grid grid-cols-2 gap-3 rounded-lg border bg-muted/40 p-3">
          <div>
            <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Wallet</p>
            <p
              data-testid="text-trading-account-wallet-balance"
              className="mt-1 font-mono text-base font-medium tabular-nums"
            >
              {funds ? fmtUsd(e6ToUsd(funds.walletE6)) : '--'}
            </p>
          </div>
          <div>
            <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Available to trade</p>
            <p
              data-testid="text-trading-account-available-balance"
              className="mt-1 font-mono text-base font-medium tabular-nums"
            >
              {funds ? fmtUsd(e6ToUsd(funds.availableE6)) : '--'}
            </p>
          </div>
          <div className="col-span-2 flex items-center justify-between border-t border-border/60 pt-2">
            <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              Reserved in resting orders
            </p>
            <p
              data-testid="text-trading-account-reserved-balance"
              className="font-mono text-xs font-medium tabular-nums"
            >
              {accountQ.data
                ? fmtUsd(e6ToUsd(accountQ.data.reservedE6))
                : '--'}
            </p>
          </div>
        </div>

        <div className="mt-4 flex rounded-md border p-1 bg-muted/30">
          <button
            type="button"
            data-testid="button-trading-account-deposit-tab"
            aria-pressed={tab === 'DEPOSIT'}
            disabled={write.running || !!unresolved}
            onClick={() => changeTab('DEPOSIT')}
            className={cn(
              "flex-1 rounded px-3 py-1.5 text-sm font-semibold transition-colors",
              tab === 'DEPOSIT' ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"
            )}
          >
            Deposit
          </button>
          <button
            type="button"
            data-testid="button-trading-account-withdraw-tab"
            aria-pressed={tab === 'WITHDRAW'}
            disabled={write.running || !!unresolved}
            onClick={() => changeTab('WITHDRAW')}
            className={cn(
              "flex-1 rounded px-3 py-1.5 text-sm font-semibold transition-colors",
              tab === 'WITHDRAW' ? "bg-background shadow-sm text-foreground" : "text-muted-foreground hover:text-foreground"
            )}
          >
            Withdraw
          </button>
        </div>

        <div className="mt-5 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="funding-amount" className="font-semibold text-muted-foreground">
                Amount (USD{'\u20ae'}0)
              </label>
              <button
                type="button"
                data-testid="button-trading-account-max"
                onClick={setMax}
                disabled={write.running || !!unresolved}
                className="font-semibold text-primary hover:text-primary/80 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Max {limitE6 !== null ? fmtUsd(e6ToUsd(limitE6)) : '--'}
              </button>
            </div>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 font-mono text-muted-foreground">{'\u20ae'}</span>
              <Input
                id="funding-amount"
                data-testid="input-trading-account-amount"
                inputMode="decimal"
                className="h-12 pl-7 font-mono text-lg tabular-nums"
                value={amountStr}
                placeholder="0.00"
                onChange={(e) => setAmountStr(acceptDecimalEdit(amountStr, e.target.value))}
                disabled={write.running || !!unresolved}
                autoComplete="off"
              />
            </div>
          </div>

          {wrongNetwork ? (
            <Button
              type="button"
              data-testid="button-trading-account-switch-network"
              variant="outline"
              className="w-full"
              onClick={() => void switchNetwork()}
            >
              Switch to X Layer Testnet
            </Button>
          ) : (
          <Button
            data-testid="button-submit-trading-account-transfer"
            className="w-full h-11 font-semibold"
            disabled={!valid || write.running || !!unresolved}
            onClick={submit}
          >
            {write.running ? (
              <>
                <Loader2 className="mr-2 size-4 animate-spin" />
                {tab === 'DEPOSIT' ? 'Depositing...' : 'Withdrawing...'}
              </>
            ) : (
              tab === 'DEPOSIT' ? (
                <>
                  <ArrowDown className="mr-2 size-4" />
                  Deposit to Trading Account
                </>
              ) : (
                <>
                  <ArrowUp className="mr-2 size-4" />
                  Withdraw to Wallet
                </>
              )
            )}
          </Button>
          )}

          {blocked ? (
            <p
              data-testid="text-trading-account-blocked"
              className="text-xs leading-relaxed text-destructive"
              role="alert"
            >
              {blocked}
            </p>
          ) : null}
          {pendingLabel ? (
            <p
              data-testid="status-trading-account-pending"
              className="text-xs leading-relaxed text-muted-foreground"
              role="status"
              aria-live="polite"
            >
              {pendingLabel}
            </p>
          ) : null}
          {unresolved ? (
            <div
              data-testid="status-trading-account-unknown"
              className="space-y-2 rounded-md border border-warn/35 bg-warn/5 p-3 text-xs leading-relaxed text-warn"
              role="status"
              aria-live="polite"
            >
              <p>
                Transaction submitted, but X Layer has not reported the outcome.
                Transfers are locked to prevent the same movement being submitted
                twice.
              </p>
              <div className="flex items-center gap-2">
                <a
                  href={explorerTxUrl(unresolved.hash)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-semibold underline-offset-2 hover:underline"
                >
                  View transaction
                  <ExternalLink className="size-3" aria-hidden />
                </a>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="button-check-trading-account-transfer"
                  disabled={checkingUnresolved}
                  onClick={() => void checkUnresolved()}
                  className="ml-auto h-8"
                >
                  {checkingUnresolved ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  ) : null}
                  Check X Layer
                </Button>
              </div>
            </div>
          ) : null}
          {!write.running && !unresolved && write.error ? (
            <p
              data-testid="status-trading-account-error"
              className="text-xs leading-relaxed text-destructive"
              role="alert"
            >
              {write.error.message}
            </p>
          ) : null}
          {!write.running && !unresolved && !write.error && write.done ? (
            <p
              data-testid="status-trading-account-done"
              className="text-xs leading-relaxed text-long"
              role="status"
              aria-live="polite"
            >
              {tab === 'DEPOSIT'
                ? 'Funds added to Trading Account.'
                : 'Funds returned to Wallet.'}
            </p>
          ) : null}
          {reconcileStatus ? (
            <p
              data-testid="status-trading-account-reconciled"
              className={cn(
                'text-xs leading-relaxed',
                reconcileStatus.tone === 'success'
                  ? 'text-long'
                  : reconcileStatus.tone === 'error'
                    ? 'text-destructive'
                    : 'text-warn',
              )}
              role={reconcileStatus.tone === 'error' ? 'alert' : 'status'}
              aria-live="polite"
            >
              {reconcileStatus.message}
            </p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
