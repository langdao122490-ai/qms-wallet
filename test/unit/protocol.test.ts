import { describe, expect, it } from 'vitest';
import {
  ALLOWED_PROVIDER_METHODS,
  FORBIDDEN_PROVIDER_METHODS,
  READ_ONLY_PROVIDER_METHODS,
  isUiEnvelope,
  UI_CHANNEL,
} from '../../src/shared/protocol';
import { dictionaries, i18nTestKeys, translate, translateError, translateWarning } from '../../src/shared/i18n';
import { CHAINS, getHostPermissions, getChain } from '../../src/shared/chains';
import { describeCalldata, mapBroadcastError } from '../../src/background/tx-service';

describe('chain configuration', () => {
  it('ships QMS Testnet and Sepolia with expected IDs and profiles', () => {
    expect(CHAINS.map((c) => c.chainId)).toEqual([19480, 11155111]);
    expect(getChain(19480).qmsWallet.profile).toBe('qms-testnet');
    expect(getChain(19480).nativeCurrency.symbol).toBe('QMS');
    expect(getChain(11155111).shortName).toBe('sep');
  });

  it('derives host permissions only from configured RPC/history origins', () => {
    const hosts = getHostPermissions();
    expect(hosts).toEqual(expect.arrayContaining([
      'https://rpc.testnet.qms.finance/*',
      'https://testnet.qmsscan.io/*',
      'https://ethereum-sepolia-rpc.publicnode.com/*',
      'https://api.etherscan.io/*',
    ]));
    expect(hosts.some((h) => h.includes('*://*') || h === '<all_urls>')).toBe(false);
    for (const h of hosts) expect(h).toMatch(/^https:\/\/[^/]+\/\*$/);
  });
});

describe('provider whitelist', () => {
  it('allows EIP-1193 reads and approvals but not dangerous or internal methods', () => {
    for (const m of ['eth_chainId', 'eth_call', 'eth_getBalance', 'eth_sendTransaction', 'personal_sign', 'eth_signTypedData_v4']) {
      expect(ALLOWED_PROVIDER_METHODS.has(m), m).toBe(true);
    }
    for (const m of [...FORBIDDEN_PROVIDER_METHODS, 'vault.create', 'wallet.state', 'eth_sendRawTransaction', 'debug_traceTransaction']) {
      expect(ALLOWED_PROVIDER_METHODS.has(m), m).toBe(false);
    }
  });

  it('keeps the read-only list free of approval methods', () => {
    for (const m of ['eth_sendTransaction', 'personal_sign', 'eth_requestAccounts', 'eth_signTypedData_v4', 'wallet_requestPermissions']) {
      expect((READ_ONLY_PROVIDER_METHODS as readonly string[]).includes(m)).toBe(false);
    }
  });

  it('allows the EIP-2255 permission methods used by QWAP/ConnectKit', () => {
    for (const m of ['wallet_getPermissions', 'wallet_requestPermissions']) {
      expect(ALLOWED_PROVIDER_METHODS.has(m), m).toBe(true);
      expect(FORBIDDEN_PROVIDER_METHODS as readonly string[]).not.toContain(m);
    }
    for (const m of ['wallet_revokePermissions', 'wallet_getCapabilities', 'wallet_sendCalls']) {
      expect(ALLOWED_PROVIDER_METHODS.has(m), m).toBe(false);
    }
  });

  it('recognizes only envelopes on the internal UI channel', () => {
    expect(isUiEnvelope({ channel: UI_CHANNEL, request: { type: 'wallet.state' } })).toBe(true);
    expect(isUiEnvelope({ channel: 'evil', request: { type: 'wallet.state' } })).toBe(false);
    expect(isUiEnvelope({ channel: UI_CHANNEL, request: { type: 42 } })).toBe(false);
    expect(isUiEnvelope(null)).toBe(false);
  });
});

describe('i18n', () => {
  it('has identical key sets for English and Chinese', () => {
    expect(Object.keys(dictionaries['zh-CN']).sort()).toEqual(Object.keys(dictionaries['en-US']).sort());
    expect(Object.keys(i18nTestKeys.zh).sort()).toEqual(Object.keys(i18nTestKeys.en).sort());
  });

  it('has no empty translations and keeps placeholders consistent', () => {
    const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const key of Object.keys(dictionaries['en-US']) as Array<keyof typeof dictionaries['en-US']>) {
      expect(dictionaries['en-US'][key].length, key).toBeGreaterThan(0);
      expect(dictionaries['zh-CN'][key].length, key).toBeGreaterThan(0);
      expect(placeholders(dictionaries['zh-CN'][key]), key).toEqual(placeholders(dictionaries['en-US'][key]));
    }
  });

  it('interpolates parameters, falls back to the raw code for unknown warnings and localizes known errors', () => {
    expect(translate('en-US', 'backup.wordOf', { current: 2, total: 12 })).toBe('Word 2 of 12');
    expect(translate('zh-CN', 'backup.wordOf', { current: 2, total: 12 })).toBe('第 2 / 12 个单词');
    expect(translateWarning('en-US', 'NEW_ADDRESS')).toContain('no transaction history');
    expect(translateWarning('en-US', 'SOME_FUTURE_CODE')).toBe('SOME_FUTURE_CODE');
    expect(translateError('en-US', { code: 'ESTIMATION_FAILED', message: 'x' })).toContain('simulation failed');
    expect(translateError('en-US', { code: 'UNKNOWN', message: 'raw message' })).toBe('raw message');
  });
});

describe('calldata and broadcast error helpers', () => {
  it('decodes known ERC-20 selectors and flags unknown calldata', () => {
    const transfer = describeCalldata('0xa9059cbb00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c80000000000000000000000000000000000000000000000000000000000000001');
    expect(transfer.known).toBe(true);
    expect(transfer.name).toBe('transfer');
    const unknown = describeCalldata('0xdeadbeef');
    expect(unknown.known).toBe(false);
    expect(describeCalldata('0x').known).toBe(true);
  });

  it('maps broadcast errors to actionable wallet codes', () => {
    expect(mapBroadcastError(new Error('nonce too low')).code).toBe('NONCE_CONFLICT');
    expect(mapBroadcastError(new Error('insufficient funds for gas * price + value')).code).toBe('INSUFFICIENT_FUNDS');
    expect(mapBroadcastError(new Error('replacement transaction underpriced')).code).toBe('REPLACEMENT_UNDERPRICED');
    expect(mapBroadcastError(new Error('weird')).code).toBe('BROADCAST_FAILED');
  });
});
