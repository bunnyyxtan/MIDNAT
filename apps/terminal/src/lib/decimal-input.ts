/**
 * Numeric field edits, without silently changing what the trader typed.
 *
 * The ticket used to strip every character the field would not accept
 * (`value.replace(/[^0-9.]/g, '')`). Stripping never fails, which is exactly
 * the problem: `1e9` became `19`, `-1` became `1`, and the ticket then priced
 * the number it invented. A field that quietly turns one order into a
 * different, plausible order is worse than one that refuses the edit.
 *
 * So an edit is either accepted as typed or rejected outright, leaving the
 * previous value in place. Normalisation is allowed in exactly one case: a
 * separator pattern that can only be read one way. `1,000` is a thousand in
 * every locale that writes it; `1,2` is twelve to one reader and one-point-two
 * to another, so it is refused rather than guessed at. Deleting separators
 * unconditionally would rebuild the original bug with a different mask.
 */

/** A plain decimal: digits, one optional point, digits. Partial input allowed. */
const DECIMAL = /^\d*(\.\d*)?$/;

/** 1,000 / 12,345.67 -- grouping in threes, unambiguous. */
const GROUPED_THOUSANDS = /^\d{1,3}(,\d{3})+(\.\d*)?$/;

/** 12,34,567 -- the lakh/crore grouping, also unambiguous. */
const GROUPED_LAKH = /^\d{1,2}(,\d{2})+,\d{3}(\.\d*)?$/;

/**
 * The value a decimal field should hold after an edit.
 *
 * Returns `next` when it is a decimal the field can represent, otherwise
 * `prev` -- the edit is refused and nothing is rewritten.
 */
export function acceptDecimalEdit(prev: string, next: string): string {
  // Whitespace AROUND a pasted figure carries no value. Whitespace inside it
  // does: "1 2" is two figures, not twelve, and an underscore is not grouping
  // in a form field. Both are refused below rather than deleted.
  const trimmed = next.trim();
  if (trimmed === '') return '';
  if (DECIMAL.test(trimmed)) return trimmed;
  if (GROUPED_THOUSANDS.test(trimmed) || GROUPED_LAKH.test(trimmed)) {
    return trimmed.replace(/,/g, '');
  }
  return prev;
}

/**
 * Parses one positive USD₮0 amount without routing through a JavaScript number.
 *
 * The collateral has six decimals. More precision is refused rather than
 * rounded or truncated, because either would ask the wallet to sign for a
 * different amount than the trader entered.
 */
export function parsePositiveE6(raw: string): bigint | null {
  const trimmed = raw.trim();
  if (!/^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(trimmed)) return null;
  const [whole = '0', fraction = ''] = trimmed.split('.');
  const value =
    BigInt(whole || '0') * 1_000_000n +
    BigInt(fraction.padEnd(6, '0') || '0');
  return value > 0n ? value : null;
}

/** Exact E6 value for a decimal input, with no float conversion. */
export function formatE6Input(value: bigint): string {
  const whole = value / 1_000_000n;
  const fraction = (value % 1_000_000n)
    .toString()
    .padStart(6, '0')
    .replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}
