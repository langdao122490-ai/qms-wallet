import { describe, expect, it } from 'vitest';
import { mergeHistory } from '../../src/background/history';
import type { TxRecord } from '../../src/shared/types';

function tx(over: Partial<TxRecord>): TxRecord {
  return {
    id: 'x', chainId: 19480, from: '0x0000000000000000000000000000000000000001', to: '0x0000000000000000000000000000000000000002',
    valueWei: '1', data: '0x', nonce: 0, type: 2, gasLimit: '25200', maxFeePerGas: '1', maxPriorityFeePerGas: '1',
    hash: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', blockNumber: '10', blockHash: null,
    status: 'finalized', source: 'history', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...over,
  };
}

describe('history merge', () => {
  it('merges explorer transactions and withdrawals, sorted by time', () => {
    const explorer = tx({ hash: '0x' + '11'.repeat(32), createdAt: '2026-01-02T00:00:00.000Z' });
    const withdrawal = tx({ id: 'withdrawal:19480:addr:5', hash: null, source: 'withdrawal', method: 'withdrawal', valueWei: '2465336951000000000', createdAt: '2026-01-03T00:00:00.000Z', nonce: -1 });
    const merged = mergeHistory([], [explorer], [withdrawal]);
    expect(merged.map((m) => m.id)).toEqual([withdrawal.id, explorer.id]);
  });

  it('local records win over explorer records with the same hash', () => {
    const hash = '0x' + '22'.repeat(32);
    const explorer = tx({ hash, status: 'included', source: 'history' });
    const local = tx({ hash, status: 'finalized', source: 'wallet', nonce: 7 });
    const merged = mergeHistory([local], [explorer], []);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.status).toBe('finalized');
    expect(merged[0]!.source).toBe('wallet');
    expect(merged[0]!.nonce).toBe(7);
  });

  it('keeps an incoming explorer transaction alongside a local outgoing one', () => {
    const merged = mergeHistory([tx({ hash: '0x' + '33'.repeat(32) })], [tx({ hash: '0x' + '44'.repeat(32), source: 'history' })], []);
    expect(merged).toHaveLength(2);
  });

  it('does not turn withdrawals into transactions with hashes', () => {
    const merged = mergeHistory([], [], [tx({ id: 'w1', hash: null, source: 'withdrawal' })]);
    expect(merged[0]!.hash).toBeNull();
    expect(merged[0]!.source).toBe('withdrawal');
  });
});
