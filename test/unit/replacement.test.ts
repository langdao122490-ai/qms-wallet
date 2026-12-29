import { describe, expect, it } from 'vitest';
import { bumpReplacementFee } from '../../src/background/tx-service';

describe('replacement fee bump (+10%)', () => {
  it('raises fees by at least 10% using ceiling integer math', () => {
    expect(bumpReplacementFee(1_000_000_000n)).toBe(1_100_000_000n);
    expect(bumpReplacementFee(101n)).toBe(112n); // 111.1 -> 112
    expect(bumpReplacementFee(10n)).toBe(11n);
    expect(bumpReplacementFee(1n)).toBe(2n);
  });

  it('keeps the exact 10% boundary for large QMS-style values', () => {
    const oldMax = 21_000_000_000n;
    expect(bumpReplacementFee(oldMax)).toBe(23_100_000_000n);
    expect(bumpReplacementFee(oldMax) * 10000n >= oldMax * 11000n).toBe(true);
  });

  it('supports a custom tighter bump when explicitly requested (still ceiling)', () => {
    expect(bumpReplacementFee(1_000n, 500)).toBe(1_050n);
    expect(bumpReplacementFee(1_001n, 500)).toBe(1_052n);
  });
});
