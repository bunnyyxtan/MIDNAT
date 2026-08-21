import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * CROSS-SURFACE FINANCIAL CONSISTENCY -- surface wiring.
 *
 * The NVDA contradiction was not a data bug. Portfolio History called
 * /api/wallet/settled-trades; the terminal's Trade History tab and the phone's
 * History segment called nothing and rendered a hardcoded "not available here
 * yet" written before the endpoint existed. Nothing in the codebase objected,
 * because nothing said the surfaces had to agree.
 *
 * This suite says it. It is a static sweep, deliberately: a runtime test can
 * only fail on the surface it drives, while the failure mode here is a *new*
 * surface quietly inventing its own answer. These assertions fail the moment a
 * page starts sourcing settled history for itself, re-implements the empty
 * state, or resurrects the retired copy.
 */

const SRC = path.resolve(import.meta.dirname, '..');
const CANONICAL_HOOK = path.join(SRC, 'lib/settled-history.ts');
const CANONICAL_VIEW = path.join(SRC, 'components/settled-history.tsx');

/** Every surface that shows a trader their settled positions. */
const SURFACES = {
  'Portfolio History': path.join(SRC, 'pages/portfolio.tsx'),
  'Terminal Trade History': path.join(SRC, 'pages/trade.tsx'),
  'Phone Positions history': path.join(SRC, 'pages/positions.tsx'),
};

function read(file: string): string {
  return readFileSync(file, 'utf8');
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(full) && !/\.test\.tsx?$/.test(full)) out.push(full);
  }
  return out;
}

const ALL_SOURCES = walk(SRC);

describe('CROSS-SURFACE FINANCIAL CONSISTENCY: settled history has one source', () => {
  it('only the canonical model talks to the settled-trades endpoint', () => {
    const callers = ALL_SOURCES.filter((f) =>
      read(f).includes('useGetWalletSettledTrades'),
    );
    expect(callers).toEqual([CANONICAL_HOOK]);
  });

  it('only the canonical view renders settled rows', () => {
    const renderers = ALL_SOURCES.filter((f) => read(f).includes('row-settled-'));
    expect(renderers).toEqual([CANONICAL_VIEW]);
  });

  it('only the canonical view owns the history empty state', () => {
    const owners = ALL_SOURCES.filter((f) =>
      read(f).includes("'empty-positions-history'"),
    );
    expect(owners).toEqual([CANONICAL_VIEW]);
  });

  for (const [name, file] of Object.entries(SURFACES)) {
    it(`${name} reads the shared state and renders the shared surface`, () => {
      const src = read(file);
      expect(src).toContain('useSettledHistory');
      expect(src).toContain('SettledHistoryView');
    });

    it(`${name} carries no retired "history unavailable here" copy`, () => {
      const src = read(file).toLowerCase();
      // The exact class of stale fallback that caused the contradiction: a
      // surface stating, on its own authority, that history cannot be shown.
      for (const dead of [
        'not available here yet',
        'history from the chain is not available',
        'position history from the chain',
      ]) {
        expect(src).not.toContain(dead);
      }
    });
  }

  it('a surface never prints zero for a count it does not know', () => {
    // `count={x ?? 0}` is how the Portfolio heading claimed a wallet had zero
    // settled trades while the API was answering UNAVAILABLE.
    for (const file of Object.values(SURFACES)) {
      expect(read(file)).not.toMatch(/count=\{[^}]*\?\?\s*0\s*\}/);
    }
  });

  it('the realised PnL card and the History table read the same state', () => {
    const portfolio = read(SURFACES['Portfolio History']);
    expect(portfolio).toContain('settledRealizedPnl(settled)');
    expect(portfolio).toContain('count={settledCount(settled)}');
    expect(portfolio).toContain('history={settled}');
  });
});

/**
 * CROSS-SURFACE FINANCIAL CONSISTENCY: unrealised PnL is one snapshot.
 *
 * Two surfaces once showed unrealised PnL a cent apart. The honest cause is
 * temporal: each surface polls the chain on its own interval, so on any given
 * tick one can be a block ahead of the other. It is NOT an accounting split,
 * and this suite holds that property in place from the source side.
 *
 * The single source is toPositionView in lib/chain/positions.ts. It derives
 * unrealizedPnl from the contract's equity view, not from the mark, and every
 * surface renders the ChainPositionView it returns rather than computing a PnL
 * of its own. These assertions fail the moment a surface starts marking a
 * position itself, which is the only way the two could split for a reason
 * other than the block moving between two reads.
 */
describe('CROSS-SURFACE FINANCIAL CONSISTENCY: unrealised PnL has one source', () => {
  const ADAPTER = path.join(SRC, 'lib/chain/positions.ts');

  it('only the position adapter derives unrealizedPnl', () => {
    // A source file may READ view.unrealizedPnl (p.unrealizedPnl === null and
    // the like); only the adapter may WRITE it, either as the object-literal
    // field it computes or as the interface field it declares. A write
    // anywhere else is a surface inventing its own PnL. The comparison
    // operators === and !== are reads, so they are excluded.
    const writes = (src: string) =>
      /\bunrealizedPnl\s*:/.test(src) || /\bunrealizedPnl\s*=[^=]/.test(src);
    const assigners = ALL_SOURCES.filter((f) => writes(read(f)));
    expect(assigners).toEqual([ADAPTER]);
  });

  it('the adapter derives PnL from the contract equity view, never from the mark', () => {
    const src = read(ADAPTER);
    // equity = collateral + price pnl - funding owed; the price leg is what
    // remains once funding is added back. Both legs are contract views.
    expect(src).toContain('equityUsd - collateralUsd + fundingPaid');
    // The PnL expression must not be a function of markPrice. A surface that
    // priced size against the mark would read (mark - entry) * units here.
    const pnlAssignment = src.slice(
      src.indexOf('const unrealizedPnl'),
      src.indexOf(';', src.indexOf('const unrealizedPnl')),
    );
    expect(pnlAssignment).not.toMatch(/markPrice|entryPrice|sizeUsd/);
  });

  it('no surface recomputes a position PnL from mark and entry', () => {
    // The shape of a hand-rolled unrealised PnL: a mark minus an entry, or a
    // size scaled by a price move. None of these belong on a surface; the
    // adapter already carries the contract's answer.
    const HAND_ROLLED = [
      /markPrice\s*-\s*.*entryPrice/,
      /entryPrice\s*-\s*.*markPrice/,
      /sizeUsd\s*\*\s*\(.*markPrice/,
    ];
    for (const file of ALL_SOURCES) {
      if (file === ADAPTER) continue;
      const src = read(file);
      for (const shape of HAND_ROLLED) {
        expect(src).not.toMatch(shape);
      }
    }
  });
});
