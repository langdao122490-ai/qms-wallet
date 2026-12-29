import { describe, expect, it } from 'vitest';
import { formatAssetAmount, formatGweiAmount, hexToUtf8OrHex, parseDecimalAmount, parseGweiToWei, shortAddress } from '../../src/shared/format';

describe('amount parsing and formatting', () => {
  it('parses native amounts with 18 decimals', () => {
    expect(parseDecimalAmount('1')).toBe(1_000_000_000_000_000_000n);
    expect(parseDecimalAmount('0.000000000000000001')).toBe(1n);
    expect(parseDecimalAmount('12.5')).toBe(12_500_000_000_000_000_000n);
  });

  it('rejects zero, negative, malformed and over-precise amounts', () => {
    expect(() => parseDecimalAmount('0')).toThrow();
    expect(() => parseDecimalAmount('-1')).toThrow();
    expect(() => parseDecimalAmount('1,5')).toThrow();
    expect(() => parseDecimalAmount('1.0000000000000000001')).toThrow();
    expect(() => parseDecimalAmount('')).toThrow();
  });

  it('formats wei without noisy zeros', () => {
    expect(formatAssetAmount('1000000000000000000')).toBe('1');
    expect(formatAssetAmount('1500000000000000000')).toBe('1.5');
    expect(formatAssetAmount('1', 6)).toBe('<0.000001');
    expect(formatGweiAmount('21000000000')).toBe('21');
    expect(formatGweiAmount('107624114')).toBe('0.1076');
  });

  it('parses gwei fee overrides', () => {
    expect(parseGweiToWei('1')).toBe(1_000_000_000n);
    expect(parseGweiToWei('0.107624114')).toBe(107_624_114n);
    expect(() => parseGweiToWei('abc')).toThrow();
    expect(() => parseGweiToWei('-1')).toThrow();
  });
});

describe('display helpers', () => {
  it('shortens addresses', () => {
    expect(shortAddress('0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', 6, 4)).toBe('0xf39F…2266');
    expect(shortAddress('0x1234')).toBe('0x1234');
  });

  it('decodes printable hex messages but leaves binary as hex', () => {
    expect(hexToUtf8OrHex('0x68656c6c6f')).toBe('hello');
    expect(hexToUtf8OrHex('0x00ff10')).toBe('0x00ff10');
  });
});
