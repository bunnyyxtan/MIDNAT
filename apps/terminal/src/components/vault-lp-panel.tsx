/**
 * Liquidity provision, straight to the vault contract.
 *
 * Every figure here is a chain read (wallet balance, vault shares, what those
 * shares convert to, what the vault will actually let you withdraw), and every
 * action is a signed transaction against the deployed vault. There is no
 * server in this path: if the chain cannot be read, the panel says so instead
 * of showing a number.
 */
import {
  PROTOCOL,
  tokensFromE6,
  vaultApproveIntent,
  vaultDepositIntent,
  vaultWithdrawIntent,
  type WriteIntent,
} from '@midnat/protocol-client';
import { Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { InfoDot, type InfoCopy } from '@/components/info-dot';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAccountChain, useProtocolChain } from '@/lib/chain/queries';
import { useProtocolWrite } from '@/lib/chain/write';
import { fmtUsd } from '@/lib/format';
import { useSession } from '@/lib/session';
import { explorerTxUrl } from '@/lib/wallet/chain';
import { cn } from '@/lib/utils';
import { e6ToUsd } from '@midnat/protocol-math';
import { parsePositiveE6 } from '@/lib/decimal-input';

type LpMode = 'DEPOSIT' | 'WITHDRAW';

const SYMBOL = PROTOCOL.collateral.symbol;

const fmtE6 = (v: bigint): string => fmtUsd(e6ToUsd(v));

/**
 * The three questions this panel gets asked, answered in place: what a deposit
 * actually buys, why the withdrawable amount can sit under the position, and
 * what the position figure is measuring.
 */
const INFO = {
  provide: {
    title: 'Vault LP Position',
    body: `Deposits mint shares at the current share price and start backing every market immediately. There is no lock-up, but withdrawals are paid out of uncommitted liquidity, so while positions are using the capital the vault can hold part of your balance back until they close.`,
    source: 'MidnatVault.deposit() and withdraw()',
  },
  wallet: {
    title: `Wallet ${SYMBOL} (not Trading Account)`,
    body: `The ${SYMBOL} balance of the connected wallet on X Layer. This is the ceiling on a deposit, and it is read from the token contract, not from a server.`,
    source: `${SYMBOL}.balanceOf(you)`,
  },
  withdrawable: {
    title: 'LP value currently withdrawable',
    body: 'The smaller of what your shares are worth and what the vault currently has uncommitted. While open positions are using the capital this sits below your position, and it recovers as they close or as fees come in.',
    formula: 'min(your share value, uncommitted liquidity)',
    source: 'MidnatVault.maxWithdraw(you)',
  },
  position: {
    title: 'Your LP position value',
    body: 'What your shares convert to right now, at the current share price. It moves with the result of the vault, so it can sit above or below what you deposited.',
    source: 'MidnatVault.convertToAssets(your shares)',
  },
} satisfies Record<string, InfoCopy>;

function Row({
  label,
  value,
  info,
}: {
  label: string;
  value: React.ReactNode;
  info?: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <span className="flex items-center gap-0.5 font-sans text-[12px] text-muted-foreground">
        {label}
        {info}
      </span>
      <span className="font-mono text-[13px] tabular-nums">{value}</span>
    </div>
  );
}

export function VaultLpPanel() {
  const { address, wrongNetwork, requestConnect } = useSession();
  const protocolQ = useProtocolChain();
  const accountQ = useAccountChain(address);
  const write = useProtocolWrite();
  const [mode, setMode] = useState<LpMode>('DEPOSIT');
  const [amount, setAmount] = useState('');
  const [lastHash, setLastHash] = useState<string | null>(null);

  const vault = protocolQ.data?.vault ?? null;
  const account = accountQ.data ?? null;
  const amountE6 = parsePositiveE6(amount);

  const walletE6 = account?.funds.walletE6 ?? null;
  const positionE6 = account ? account.vaultAssets / (10n ** BigInt(PROTOCOL.collateral.decimals - 6)) : null;
  const maxWithdrawE6 = account
    ? account.vaultMaxWithdraw / (10n ** BigInt(PROTOCOL.collateral.decimals - 6))
    : null;

  const limitE6 = mode === 'DEPOSIT' ? walletE6 : maxWithdrawE6;

  const blocked = useMemo((): string | null => {
    if (!address) return null;
    if (wrongNetwork) return `Switch your wallet to ${PROTOCOL.networkLabel} to provide liquidity.`;
    // Vault deposits revert LaunchLocked() while the LIVE clearing house
    // reports launch disabled, read here from useProtocolChain rather than the
    // deploy-time manifest. Withdrawals are not launch-gated and stay open
    // whatever the launch state. Loading and unavailable are worded distinctly
    // from locked so an unknown launch state is never described as held.
    if (mode === 'DEPOSIT') {
      if (protocolQ.isError) {
        return 'Whether vault deposits are open cannot be read from the chain right now, so no deposit is sent until it can. Withdrawals stay available.';
      }
      if (!protocolQ.data) {
        return 'Checking whether vault deposits are open on this release\u2026 Withdrawals stay available.';
      }
      if (!protocolQ.data.launchEnabled) {
        return 'Vault deposits are held on this testnet release until its launch review is activated on chain. Withdrawals stay available.';
      }
    }
    if (protocolQ.isError || accountQ.isError) {
      return 'Vault state cannot be read from the chain right now, so deposits and withdrawals are unavailable.';
    }
    if (!vault || !account) return null;
    if (mode === 'DEPOSIT' && vault.isInsolvent) {
      return 'The vault is insolvent, so it is not accepting deposits.';
    }
    if (amountE6 === null) return null;
    if (limitE6 !== null && amountE6 > limitE6) {
      return mode === 'DEPOSIT'
        ? `Your wallet holds ${fmtE6(limitE6)} ${SYMBOL}.`
        : `The vault will release ${fmtE6(limitE6)} ${SYMBOL} right now. The rest is backing open positions.`;
    }
    return null;
  }, [address, wrongNetwork, protocolQ.isError, protocolQ.data, accountQ.isError, vault, account, mode, amountE6, limitE6]);

  const canSubmit =
    !!address &&
    !wrongNetwork &&
    !!vault &&
    !!account &&
    amountE6 !== null &&
    blocked === null &&
    !write.running;

  async function submit() {
    if (!canSubmit || amountE6 === null || !account || !address) return;
    setLastHash(null);
    const tokens = tokensFromE6(amountE6);
    const intents: WriteIntent[] = [];
    if (mode === 'DEPOSIT') {
      if (account.vaultAllowanceE6 < amountE6) intents.push(vaultApproveIntent(tokens));
      intents.push(vaultDepositIntent(tokens, address as `0x${string}`));
    } else {
      intents.push(vaultWithdrawIntent(tokens, address as `0x${string}`, address as `0x${string}`));
    }
    const result = await write.run(intents, {
      actionLabel: mode === 'DEPOSIT' ? 'Deposit' : 'Withdraw',
    });
    // Raised the acknowledgement instead: no hash, no error, no state change.
    if (result.blocked) return;
    if (result.hashes.length > 0) setLastHash(result.hashes[result.hashes.length - 1]!);
    if (result.ok) setAmount('');
  }

  const activeStep = write.steps[write.activeIndex] ?? null;
  const pendingLabel =
    write.running && activeStep
      ? activeStep.phase === 'SIGNING'
        ? `Confirm in your wallet: ${activeStep.intent.label}`
        : `${activeStep.intent.label}: waiting for the chain`
      : null;

  return (
    <Card className="panel-card p-5 md:p-6" data-testid="panel-vault-lp">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-0.5">
            <p className="font-sans text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              Vault LP Position
            </p>
            <InfoDot {...INFO.provide} testId="info-lp-provide" />
          </div>
          <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
            Deposits here mint vault shares and do not fund trading positions. Trading Account funding is managed separately.
          </p>
        </div>
        <div className="flex rounded-md border border-border/70 p-0.5" role="tablist">
          {(['DEPOSIT', 'WITHDRAW'] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              data-testid={`tab-lp-${m.toLowerCase()}`}
              onClick={() => {
                setMode(m);
                setAmount('');
                write.reset();
              }}
              className={cn(
                'rounded px-3 py-1.5 font-sans text-[12px] font-semibold uppercase tracking-[0.1em] transition-colors',
                mode === m
                  ? 'bg-foreground/10 text-foreground'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {m === 'DEPOSIT' ? 'Deposit' : 'Withdraw'}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-5 grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div>
          <Label htmlFor="lp-amount" className="text-[12px] text-muted-foreground">
            Amount ({SYMBOL})
          </Label>
          <div className="mt-1.5 flex gap-2">
            <Input
              id="lp-amount"
              data-testid="input-lp-amount"
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="font-mono text-[15px] tabular-nums"
            />
            <Button
              type="button"
              variant="outline"
              data-testid="button-lp-max"
              disabled={limitE6 === null || limitE6 <= 0n}
              onClick={() => limitE6 !== null && setAmount((Number(limitE6) / 1e6).toFixed(6).replace(/0+$/, '').replace(/\.$/, ''))}
            >
              Max
            </Button>
          </div>
          <div className="mt-3 divide-y divide-border/50">
            {mode === 'DEPOSIT' ? (
              <Row
                label={`Wallet ${SYMBOL} (not Trading Account)`}
                info={<InfoDot {...INFO.wallet} testId="info-lp-wallet" />}
                value={
                  walletE6 === null ? (
                    <span className="text-muted-foreground/70">Connect wallet</span>
                  ) : (
                    `${fmtE6(walletE6)} ${SYMBOL}`
                  )
                }
              />
            ) : (
              <Row
                label="LP value currently withdrawable"
                info={<InfoDot {...INFO.withdrawable} testId="info-lp-withdrawable" />}
                value={
                  maxWithdrawE6 === null ? (
                    <span className="text-muted-foreground/70">Connect wallet</span>
                  ) : (
                    `${fmtE6(maxWithdrawE6)} ${SYMBOL}`
                  )
                }
              />
            )}
            <Row
              label="Your LP position value"
              info={<InfoDot {...INFO.position} testId="info-lp-position" />}
              value={
                positionE6 === null ? (
                  <span className="text-muted-foreground/70">Connect wallet</span>
                ) : (
                  `${fmtE6(positionE6)} ${SYMBOL}`
                )
              }
            />
          </div>
        </div>

        <div className="flex flex-col justify-between gap-3">
          <div className="space-y-2">
            {blocked && (
              <p
                data-testid="text-lp-blocked"
                className="rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-[12px] leading-relaxed text-foreground/80"
              >
                {blocked}
              </p>
            )}
            {pendingLabel && (
              <p
                data-testid="text-lp-pending"
                className="flex items-center gap-2 text-[12px] text-muted-foreground"
              >
                <Loader2 className="size-3.5 animate-spin" aria-hidden />
                {pendingLabel}
              </p>
            )}
            {!write.running && write.unknown && (
              <p data-testid="text-lp-unknown" className="text-[12px] leading-relaxed text-foreground/80">
                Your transaction was submitted but the chain has not reported its
                outcome yet. Check your wallet activity before trying again.
              </p>
            )}
            {!write.running && !write.unknown && write.error && (
              <p data-testid="text-lp-error" className="text-[12px] leading-relaxed text-foreground/80">
                <span className="font-semibold">{write.error.title}.</span> {write.error.message}
              </p>
            )}
            {!write.running && !write.error && write.done && (
              <p data-testid="text-lp-done" className="text-[12px] leading-relaxed text-muted-foreground">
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

          {!address ? (
            <Button
              type="button"
              data-testid="button-lp-connect"
              className="w-full"
              onClick={() => requestConnect({ kind: 'GENERAL' })}
            >
              Connect wallet
            </Button>
          ) : (
            <Button
              type="button"
              data-testid="button-lp-submit"
              className="w-full"
              disabled={!canSubmit}
              onClick={() => void submit()}
            >
              {write.running ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : mode === 'DEPOSIT' ? (
                `Deposit ${SYMBOL}`
              ) : (
                `Withdraw ${SYMBOL}`
              )}
            </Button>
          )}
          <p className="font-mono text-[10px] leading-relaxed tracking-[0.02em] text-muted-foreground/70">
            {mode === 'DEPOSIT'
              ? 'Deposits mint vault shares. Your share of trader PnL and fees moves with the vault, up and down.'
              : 'Withdrawals return funds to your wallet, never to your Trading Account. They are limited to vault capital that is not backing open positions.'}
          </p>
        </div>
      </div>
    </Card>
  );
}
