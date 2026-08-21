import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  fmtLeverage,
  fmtLiqDistance,
  fmtPct,
  fmtPnl,
  fmtPrice,
  fmtUsd,
  fmtUsdCompact,
  liqDistanceLabel,
  liqDistToneClass,
  liqFallSentence,
  liqPriceToneClass,
  liqReadout,
  liqTone,
  liqUrgency,
} from './format';

/**
 * The money and percent precision laws.
 *
 * These exist because of two shipped defects of the same shape: a live
 * position losing half a cent rendered "-$0.00" -- a signed zero, telling the
 * trader they were flat -- and an Intelligence answer printing a funding rate
 * as "0.0048000000000000004%", which is the IEEE-754 representation of a
 * number, not a number anyone would write.
 *
 * Both come from formatting decided at the call site. The law lives in
 * format.ts, and these tests hold it there.
 */

describe('fmtPnl: exact zero', () => {
  it('prints unsigned $0.00 for a flat position', () => {
    expect(fmtPnl(0)).toBe('$0.00');
  });

  it('prints unsigned $0.00 for negative zero', () => {
    // -0 arrives from arithmetic like `-1 * 0` and from JSON round-trips.
    expect(fmtPnl(-0)).toBe('$0.00');
    expect(fmtPnl(-1 * 0)).toBe('$0.00');
  });
});

describe('fmtPnl: sub-cent values keep their meaning', () => {
  it('shows a positive sub-cent gain', () => {
    expect(fmtPnl(0.005519)).toBe('+$0.0055');
    expect(fmtPnl(0.004)).toBe('+$0.004');
    expect(fmtPnl(0.0001)).toBe('+$0.0001');
  });

  it('shows a negative sub-cent loss instead of -$0.00', () => {
    expect(fmtPnl(-0.005519)).toBe('-$0.0055');
    expect(fmtPnl(-0.004)).toBe('-$0.004');
    expect(fmtPnl(-0.0001)).toBe('-$0.0001');
  });

  it('resolves to the collateral token, which is E6', () => {
    // 0.000001 is the smallest amount the protocol can hold, so it is the
    // smallest amount worth printing exactly.
    expect(fmtPnl(0.000001)).toBe('+$0.000001');
    expect(fmtPnl(-0.000001)).toBe('-$0.000001');
  });

  it('states which side of zero unrepresentable dust is on', () => {
    expect(fmtPnl(1e-9)).toBe('<$0.000001');
    expect(fmtPnl(-1e-9)).toBe('>-$0.000001');
  });
});

describe('fmtPnl: ordinary values stay restrained', () => {
  it('keeps two decimals at or above a cent', () => {
    expect(fmtPnl(12.4)).toBe('+$12.40');
    expect(fmtPnl(-3.1)).toBe('-$3.10');
    expect(fmtPnl(0.01)).toBe('+$0.01');
    expect(fmtPnl(-0.01)).toBe('-$0.01');
    expect(fmtPnl(1234.5)).toBe('+$1,234.50');
    expect(fmtPnl(-1234.567)).toBe('-$1,234.57');
  });

  it('refuses to invent a number it was not given', () => {
    expect(fmtPnl(Number.NaN)).toBe('--');
    expect(fmtPnl(Number.POSITIVE_INFINITY)).toBe('--');
  });
});

describe('fmtPnl: no non-zero value ever renders as zero', () => {
  const magnitudes = [
    1e-9, 1e-7, 1e-6, 5e-6, 1e-5, 9.9e-5, 1e-4, 5.5e-4, 1e-3, 4.9e-3, 5e-3,
    9.99e-3, 0.01, 0.014, 0.05, 0.999, 1, 7.005, 99.994, 1000.5, 1e6, 1e9,
  ];

  it('never prints a signed zero', () => {
    for (const m of [...magnitudes, ...magnitudes.map((n) => -n)]) {
      const out = fmtPnl(m);
      expect(out, `fmtPnl(${m})`).not.toBe('-$0.00');
      expect(out, `fmtPnl(${m})`).not.toMatch(/^-\$0\.0+$/);
    }
  });

  it('reserves the zero rendering for exact zero', () => {
    for (const m of [...magnitudes, ...magnitudes.map((n) => -n)]) {
      expect(fmtPnl(m), `fmtPnl(${m})`).not.toBe('$0.00');
    }
    expect(fmtPnl(0)).toBe('$0.00');
  });

  it('never exposes a floating-point representation artifact', () => {
    for (const m of [...magnitudes, ...magnitudes.map((n) => -n)]) {
      // Seven or more decimals means the formatter surrendered to the float.
      expect(fmtPnl(m), `fmtPnl(${m})`).not.toMatch(/\.\d{7,}/);
    }
  });
});

describe('fmtUsd', () => {
  it('formats ordinary money', () => {
    expect(fmtUsd(0)).toBe('$0.00');
    expect(fmtUsd(1234.56)).toBe('$1,234.56');
    expect(fmtUsd(0.01)).toBe('$0.01');
  });

  it('carries sub-cent precision rather than collapsing to zero', () => {
    expect(fmtUsd(0.004)).toBe('$0.004');
    expect(fmtUsd(-0.001)).toBe('-$0.001');
    expect(fmtUsd(-0.0055)).toBe('-$0.0055');
  });

  it('shares the law with the compact form', () => {
    expect(fmtUsdCompact(0)).toBe('$0.00');
    expect(fmtUsdCompact(-0.004)).toBe('-$0.004');
    expect(fmtUsdCompact(412.5)).toBe('$412.50');
    expect(fmtUsdCompact(1_240_000)).toBe('$1.24M');
  });
});

describe('fmtPct', () => {
  it('renders the funding rate that shipped as a raw float', () => {
    // The exact value that reached a trader as "0.0048000000000000004%".
    expect(fmtPct(0.0048000000000000004)).toBe('+0.0048%');
    expect(fmtPct(0.0048000000000000004, { signed: false })).toBe('0.0048%');
  });

  it('keeps the contract clamp legible', () => {
    // +/-0.0125% per hour is the clamp; two decimals would print 0.01%.
    expect(fmtPct(0.0125)).toBe('+0.0125%');
    expect(fmtPct(-0.0125)).toBe('-0.0125%');
  });

  it('keeps ordinary percentages in their familiar shape', () => {
    expect(fmtPct(1.5)).toBe('+1.50%');
    expect(fmtPct(-0.8)).toBe('-0.80%');
    expect(fmtPct(12.3456)).toBe('+12.35%');
    expect(fmtPct(0)).toBe('+0.00%');
    expect(fmtPct(1.24, { signed: false })).toBe('1.24%');
  });

  it('honours a pinned precision', () => {
    expect(fmtPct(1.5, { digits: 4 })).toBe('+1.50%');
    expect(fmtPct(0.00481, { digits: 3 })).toBe('+0.005%');
  });

  it('says nothing rather than guessing', () => {
    expect(fmtPct(null)).toBe('--');
    expect(fmtPct(undefined)).toBe('--');
    expect(fmtPct(Number.NaN)).toBe('--');
  });

  it('never prints a live rate as flat', () => {
    for (const n of [1e-7, 1e-6, 1e-5, 1e-4, 1e-3, 0.0048, 0.0125, 0.05]) {
      expect(fmtPct(n), `fmtPct(${n})`).not.toMatch(/^\+0\.0+%$/);
      expect(fmtPct(-n), `fmtPct(${-n})`).not.toMatch(/^-0\.0+%$/);
      expect(fmtPct(n), `fmtPct(${n})`).not.toMatch(/\.\d{7,}/);
    }
  });
});

/**
 * Parity: every surface that shows PnL goes through the law.
 *
 * The defect was not that fmtPnl was wrong everywhere -- it was right
 * nowhere in particular, because each surface decided its own precision. A
 * component that renders a PnL field and does not import the law is how the
 * next "-$0.00" ships.
 */
describe('parity across PnL consumers', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const componentsDir = join(here, '..', 'components');

  function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = join(dir, e.name);
      if (e.isDirectory()) return walk(p);
      return e.isFile() && /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
    });
  }

  const PNL_FIELD = /\b(unrealizedPnl|realizedPnl|pnlUsd|fundingPaid|estPnl)\b/;

  it('formats every rendered PnL field through fmtPnl', () => {
    const offenders: string[] = [];
    for (const file of walk(componentsDir)) {
      const src = readFileSync(file, 'utf8');
      // Only files that actually print the value in markup are consumers.
      if (!PNL_FIELD.test(src)) continue;
      if (!/\{[^}]*\b(unrealizedPnl|realizedPnl|pnlUsd|fundingPaid|estPnl)\b/.test(src)) continue;
      if (!src.includes('fmtPnl')) offenders.push(file);
    }
    expect(offenders, 'PnL rendered without the shared law').toEqual([]);
  });

  it('leaves no hand-rolled money formatter in a component', () => {
    // Money is the scope: a dollar sign written next to a locally rounded
    // number is exactly the pattern that produced "-$0.00". A percent or a
    // leverage multiple rounded at the call site is a different question,
    // and flagging it here would only teach the next author to evade this
    // test rather than use the law.
    const MONEY_AT_CALL_SITE = [
      /\$\$\{[^}]*toFixed\(/, //  `$${x.toFixed(2)}`
      /\$\{[^}]*\.toFixed\([^)]*\)\}\s*(?:USD|usd)/, // `${x.toFixed(2)} USD`
      /Intl\.NumberFormat\([^)]*currency/, // a second currency formatter
    ];
    const offenders: string[] = [];
    for (const file of walk(componentsDir)) {
      const src = readFileSync(file, 'utf8');
      if (MONEY_AT_CALL_SITE.some((re) => re.test(src))) offenders.push(file);
    }
    expect(offenders, 'money formatted outside format.ts').toEqual([]);
  });
});

describe('the null placeholder is one token', () => {
  /**
   * Two placeholders shipped side by side once: a sweep rewrote some cells to
   * a bare hyphen while the rest of the terminal kept "--", so one screen held
   * two different kinds of nothing. A bare hyphen is also a minus sign in a
   * column of numbers. The token is pinned here, in the module every cell
   * formats through, and the scan below keeps call sites from re-inventing it.
   */
  const PLACEHOLDER = '--';

  it('is what every formatter falls back to', () => {
    expect(fmtPrice(null)).toBe(PLACEHOLDER);
    expect(fmtPrice(undefined)).toBe(PLACEHOLDER);
    expect(fmtUsd(Number.NaN)).toBe(PLACEHOLDER);
    expect(fmtLeverage(0)).toBe(PLACEHOLDER);
    expect(fmtPct(null)).toBe(PLACEHOLDER);
    expect(fmtLiqDistance(null)).toBe(PLACEHOLDER);
    expect(fmtPnl(Number.NaN)).toBe(PLACEHOLDER);
    expect(liqReadout({ liquidationPrice: 0, liquidationState: 'UNKNOWN_TO_THIS_CLIENT' }).label).toBe(
      PLACEHOLDER,
    );
  });

  it('is not written as a bare hyphen in any rendered surface', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    function walk(dir: string): string[] {
      return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const p = join(dir, e.name);
        if (e.isDirectory()) return walk(p);
        return e.isFile() && /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
      });
    }
    // A fallback or default that is a lone hyphen: `? '-'`, `: '-'`, `?? '-'`,
    // `value="-"`. A signed pair ('+' / '-') and string plumbing are not
    // placeholders, so they are left alone rather than flagged into evasion.
    const BARE = /(?:\?\?|\?|:|=)\s*(['"])-\1/;
    const NOT_A_PLACEHOLDER = /'\+'|"\+"|replace\(|split\(|join\(/;
    const offenders: string[] = [];
    for (const dir of ['components', 'pages']) {
      for (const file of walk(join(here, '..', dir))) {
        readFileSync(file, 'utf8')
          .split('\n')
          .forEach((line, i) => {
            if (BARE.test(line) && !NOT_A_PLACEHOLDER.test(line)) {
              offenders.push(`${file}:${i + 1}`);
            }
          });
      }
    }
    expect(offenders, `placeholder must be "${PLACEHOLDER}"`).toEqual([]);
  });
});

/**
 * Liquidation tone.
 *
 * Shipped defect: the liquidation price was painted amber by the column, not
 * by the risk. A $1 NVDA long at 1x, entry 226.16, anchored mark 219.94, has
 * a contract-exact threshold of 3.11 sitting 98.6% away, and the terminal
 * showed it in warning amber next to a calm distance. It reads as a broken
 * number and as an alarm at the same time.
 */
describe('liquidation tone follows the distance, not the field', () => {
  it('leaves a far threshold calm', () => {
    expect(liqTone(98.6, 'PRICE')).toBe('CALM');
    // The price is plain data at that range: no colour of its own.
    expect(liqPriceToneClass(liqTone(98.6, 'PRICE'))).toBe('');
    expect(liqDistToneClass(liqTone(98.6, 'PRICE'))).toBe('text-muted-foreground');
  });

  it('warns inside ten percent and escalates past the threshold', () => {
    expect(liqTone(9.9, 'PRICE')).toBe('NEAR');
    expect(liqTone(10, 'PRICE')).toBe('CALM');
    expect(liqTone(0, 'PRICE')).toBe('CRITICAL');
    expect(liqTone(-5, 'PRICE')).toBe('CRITICAL');
    // A position already past liquidating must not look like one that is
    // merely close: same colour would collapse the only severity step there is.
    expect(liqPriceToneClass('CRITICAL')).not.toBe(liqPriceToneClass('NEAR'));
    expect(liqDistToneClass('CRITICAL')).not.toBe(liqDistToneClass('NEAR'));
  });

  it('takes the contract state over any distance arithmetic', () => {
    expect(liqTone(null, 'ALWAYS')).toBe('CRITICAL');
    expect(liqTone(42, 'ALWAYS')).toBe('CRITICAL');
    expect(liqTone(null, 'UNREACHABLE')).toBe('CALM');
  });

  it('says nothing when no threshold was served', () => {
    expect(liqTone(null, 'PRICE')).toBe('UNKNOWN');
    expect(liqTone(Number.NaN, 'PRICE')).toBe('UNKNOWN');
    expect(liqPriceToneClass('UNKNOWN')).toBe('text-muted-foreground');
  });
});

/**
 * Drift guard.
 *
 * The amber came back three times in this change alone: the table, the card
 * and the sheet were fixed, and the Inspector, the portfolio summary, the
 * compact strip and the order ticket were each still painting a liquidation
 * figure amber by hand. A colour literal near a liquidation figure is the
 * defect; the tone helpers are the only sanctioned source.
 */
describe('no liquidation surface picks its own colour', () => {
  const COLOUR = /\b(?:text|bg)-(?:warn|short)\b/;
  const LIQ = /liq/i;
  const WINDOW = 3;

  function walkTsx(dir: string): string[] {
    const out: string[] = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) out.push(...walkTsx(full));
      else if (e.name.endsWith('.tsx')) out.push(full);
    }
    return out;
  }

  it('routes every liquidation colour through the tone helpers', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const offenders: string[] = [];
    const exempt: string[] = [];
    let toneUsers = 0;
    for (const dir of ['components', 'pages']) {
      for (const file of walkTsx(join(here, '..', dir))) {
        const src = readFileSync(file, 'utf8');
        if (/liq(?:Price|Dist|Bar)ToneClass|liqTone\(/.test(src)) toneUsers += 1;
        const lines = src.split('\n');
        lines.forEach((line, i) => {
          if (!COLOUR.test(line)) return;
          const window = lines
            .slice(Math.max(0, i - WINDOW), i + WINDOW + 1)
            .join('\n');
          if (!LIQ.test(window)) return;
          // A settled outcome is not a risk tone: a trade that WAS liquidated
          // is red because it happened, and no distance exists to grade. The
          // opt out is a marker on the two lines above, so it cannot be
          // granted by a word that happens to appear on the line itself.
          const marker = lines.slice(Math.max(0, i - 2), i).join('\n');
          if (marker.includes('liq-tone-exempt')) exempt.push(`${file}:${i + 1}`);
          else offenders.push(`${file}:${i + 1}`);
        });
      }
    }
    expect(
      offenders,
      'liquidation tone comes from liqPriceToneClass / liqDistToneClass / liqBarToneClass',
    ).toEqual([]);
    // A scan that matches nothing passes forever. The law is only enforced
    // while the surfaces it names still call the helpers.
    expect(toneUsers, 'tone helpers must still be in use').toBeGreaterThanOrEqual(6);
    // Three settled-outcome labels hold the exemption: the two history
    // outcomes and the trade record's own state chip, which reports how a
    // position ENDED. A fourth is a decision, not a detail, so it costs an
    // edit here.
    expect(exempt.length, `settled-outcome exemptions: ${exempt.join(', ')}`).toBe(3);
  });
});

describe('the position that bites first', () => {
  it('ranks a position at the threshold above every measured distance', () => {
    expect(liqUrgency(null, 'ALWAYS')).toBeLessThan(liqUrgency(0.1, 'PRICE')!);
    // Sorting on distance alone silently drops the ALWAYS position, which has
    // no distance, and names a calm position as the nearest one in the book.
    expect(liqUrgency(null, 'ALWAYS')).not.toBeNull();
  });

  it('gives an unmeasurable position no claim on the readout', () => {
    expect(liqUrgency(null, 'UNREACHABLE')).toBeNull();
    expect(liqUrgency(null, 'PRICE')).toBeNull();
    expect(liqUrgency(Number.NaN, 'PRICE')).toBeNull();
  });

  it('orders measured distances nearest first', () => {
    expect(liqUrgency(4, 'PRICE')).toBeLessThan(liqUrgency(40, 'PRICE')!);
  });

  it('lets the state speak when there is no number to print', () => {
    expect(liqDistanceLabel(null, 'ALWAYS')).toBe('at risk');
    expect(liqDistanceLabel(null, 'PRICE')).toBe('--');
    expect(liqDistanceLabel(98.586, 'PRICE', { suffix: ' away' })).toBe('98.59% away');
  });

  /**
   * State beats arithmetic in both directions. Real chain views never pair a
   * distance with UNREACHABLE or ALWAYS, but a helper that trusts whichever
   * input it happens to read is one wire change away from ranking a nonsense
   * negative above every real position in the book.
   */
  it('holds the contract state over any distance it is handed', () => {
    const dists = [null, Number.NaN, -5, 0, 42];
    for (const d of dists) {
      expect(liqTone(d, 'ALWAYS'), `ALWAYS with ${d}`).toBe('CRITICAL');
      expect(liqUrgency(d, 'ALWAYS'), `ALWAYS with ${d}`).toBe(Number.NEGATIVE_INFINITY);
      expect(liqDistanceLabel(d, 'ALWAYS'), `ALWAYS with ${d}`).toBe('at risk');

      expect(liqTone(d, 'UNREACHABLE'), `UNREACHABLE with ${d}`).toBe('CALM');
      expect(liqUrgency(d, 'UNREACHABLE'), `UNREACHABLE with ${d}`).toBeNull();
      expect(liqDistanceLabel(d, 'UNREACHABLE'), `UNREACHABLE with ${d}`).toBe('none');
    }
  });

  it('reads the distance only when the state leaves it to the number', () => {
    for (const state of ['PRICE', 'UNKNOWN_TO_THIS_CLIENT']) {
      expect(liqUrgency(null, state)).toBeNull();
      expect(liqUrgency(Number.NaN, state)).toBeNull();
      // Crossed positions keep their sign, so the deepest one is the nearest.
      expect(liqUrgency(-9, state)).toBeLessThan(liqUrgency(-2, state)!);
      expect(liqUrgency(-2, state)).toBeLessThan(liqUrgency(0.5, state)!);
      expect(liqDistanceLabel(-9, state)).toBe('at risk');
      expect(liqDistanceLabel(null, state)).toBe('--');
    }
  });
});

describe('liquidation spelled out as the move it requires', () => {
  const nvda = {
    symbol: 'NVDA',
    side: 'LONG',
    liquidationPrice: 3.11,
    liquidationState: 'PRICE',
    markPrice: 219.94,
  };

  it('reads the 1x case as a fall, not as a bare number', () => {
    expect(liqFallSentence(nvda, 98.586)).toBe(
      'NVDA would have to fall 98.6% from the anchored mark to 3.11 before the keeper can close this.',
    );
  });

  it('turns the sentence around for a short', () => {
    const line = liqFallSentence(
      { ...nvda, side: 'SHORT', liquidationPrice: 260.5, markPrice: 219.94 },
      18.4,
    );
    expect(line).toContain('would have to rise 18.4%');
    expect(line).toContain('to 260.50');
  });

  it('stays silent when there is nothing to spell out', () => {
    expect(liqFallSentence({ ...nvda, liquidationState: 'ALWAYS' }, -3)).toBeNull();
    expect(liqFallSentence({ ...nvda, liquidationState: 'UNREACHABLE' }, 99)).toBeNull();
    expect(liqFallSentence(nvda, null)).toBeNull();
    expect(liqFallSentence({ ...nvda, markPrice: null }, 98.6)).toBeNull();
    // At or past the threshold the label already says "at risk"; a sentence
    // about a fall that has happened would be false comfort.
    expect(liqFallSentence(nvda, 0)).toBeNull();
  });
});
