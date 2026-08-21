import { describe, expect, it } from 'vitest';
import {
  acceptDecimalEdit,
  formatE6Input,
  parsePositiveE6,
} from './decimal-input';

describe('acceptDecimalEdit', () => {
  it('accepts plain decimals as typed', () => {
    expect(acceptDecimalEdit('', '1')).toBe('1');
    expect(acceptDecimalEdit('1', '1.')).toBe('1.');
    expect(acceptDecimalEdit('1.', '1.5')).toBe('1.5');
    expect(acceptDecimalEdit('', '.5')).toBe('.5');
    expect(acceptDecimalEdit('12', '')).toBe('');
  });

  it('refuses scientific notation instead of turning it into another number', () => {
    // The old strip turned this into 19 and priced it.
    expect(acceptDecimalEdit('1', '1e9')).toBe('1');
    expect(acceptDecimalEdit('', '1E9')).toBe('');
  });

  it('refuses a negative instead of flipping it positive', () => {
    expect(acceptDecimalEdit('', '-1')).toBe('');
    expect(acceptDecimalEdit('25', '-25')).toBe('25');
  });

  it('refuses letters and symbols rather than emptying the field', () => {
    expect(acceptDecimalEdit('25', 'abc')).toBe('25');
    expect(acceptDecimalEdit('25', '25abc')).toBe('25');
    expect(acceptDecimalEdit('25', '$25')).toBe('25');
    expect(acceptDecimalEdit('25', '25%')).toBe('25');
  });

  it('refuses a second decimal point', () => {
    expect(acceptDecimalEdit('1.2', '1.2.3')).toBe('1.2');
  });

  it('keeps a pasted figure whose grouping can only be read one way', () => {
    expect(acceptDecimalEdit('', '1,000')).toBe('1000');
    expect(acceptDecimalEdit('', '12,345.67')).toBe('12345.67');
    // Lakh grouping, from an Indian keyboard or spreadsheet.
    expect(acceptDecimalEdit('', '12,34,567')).toBe('1234567');
    expect(acceptDecimalEdit('', ' 12.50 ')).toBe('12.50');
  });

  it('refuses separators that could mean two different numbers', () => {
    // "1,2" is twelve to one reader and one-point-two to another. Deleting the
    // comma would pick one silently -- the exact bug this module exists to end.
    expect(acceptDecimalEdit('7', '1,2')).toBe('7');
    expect(acceptDecimalEdit('7', '1,23')).toBe('7');
    expect(acceptDecimalEdit('7', '1,0000')).toBe('7');
    // Whitespace and underscores inside the figure are not grouping either.
    expect(acceptDecimalEdit('7', '1 2')).toBe('7');
    expect(acceptDecimalEdit('7', '1_2')).toBe('7');
    expect(acceptDecimalEdit('7', '1_000')).toBe('7');
    // European decimal comma: refused rather than read as a thousand.
    expect(acceptDecimalEdit('7', '1,5')).toBe('7');
  });

  it('never returns a value the field could not have produced by typing', () => {
    for (const bad of ['1e9', '-1', 'abc', '1.2.3', 'Infinity', 'NaN', '0x10', '1/2', '1,2', '1 2', '1_2']) {
      const out = acceptDecimalEdit('7', bad);
      expect(out).toBe('7');
    }
  });
});

describe('exact E6 amounts', () => {
  it('parses protocol money without floating-point conversion', () => {
    expect(parsePositiveE6('1')).toBe(1_000_000n);
    expect(parsePositiveE6('1.000001')).toBe(1_000_001n);
    expect(parsePositiveE6('.5')).toBe(500_000n);
    expect(parsePositiveE6('999999999.999999')).toBe(999_999_999_999_999n);
  });

  it('refuses zero and any amount the protocol would have to round', () => {
    expect(parsePositiveE6('0')).toBeNull();
    expect(parsePositiveE6('0.000000')).toBeNull();
    expect(parsePositiveE6('0.0000001')).toBeNull();
    expect(parsePositiveE6('1.0000009')).toBeNull();
  });

  it('round-trips exact on-chain balances for Max controls', () => {
    for (const amount of [1n, 1_000_000n, 10_959_094n, 999_999_999_999_999n]) {
      expect(parsePositiveE6(formatE6Input(amount))).toBe(amount);
    }
  });
});
