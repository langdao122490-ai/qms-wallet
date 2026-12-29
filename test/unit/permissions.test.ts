import { describe, expect, it } from 'vitest';
import { buildEthAccountsPermission, parseWalletRequestPermissions } from '../../src/shared/permissions';

function errorCode(fn: () => unknown): number | undefined {
  try {
    fn();
  } catch (error) {
    return (error as { code?: number }).code;
  }
  return undefined;
}

describe('EIP-2255 wallet permissions', () => {
  it('accepts the eth_accounts permission shape used by injected connectors', () => {
    expect(parseWalletRequestPermissions([{ eth_accounts: {} }])).toEqual({ parentCapability: 'eth_accounts' });
  });

  it('rejects malformed permission requests with JSON-RPC invalid params', () => {
    expect(errorCode(() => parseWalletRequestPermissions([]))).toBe(-32602);
    expect(errorCode(() => parseWalletRequestPermissions({ eth_accounts: {} }))).toBe(-32602);
    expect(errorCode(() => parseWalletRequestPermissions([{}]))).toBe(-32602);
    expect(errorCode(() => parseWalletRequestPermissions([{ eth_accounts: null }]))).toBe(-32602);
    expect(errorCode(() => parseWalletRequestPermissions([{ eth_accounts: {} }, { eth_accounts: {} }]))).toBe(-32602);
  });

  it('rejects unsupported permissions and caveats with EIP-1193 code 4200', () => {
    expect(errorCode(() => parseWalletRequestPermissions([{ eth_accounts: {}, eth_sign: {} }]))).toBe(4200);
    expect(errorCode(() => parseWalletRequestPermissions([{ eth_accounts: { requiredMethods: ['eth_sign'] } }]))).toBe(4200);
  });

  it('returns the requested account as a restrictReturnedAccounts caveat', () => {
    const permission = buildEthAccountsPermission({
      origin: 'https://testnet.qwap.xyz',
      address: '0x0000000000000000000000000000000000000001',
      id: 'permission-id',
      date: 1234,
    });
    expect(permission).toEqual({
      id: 'permission-id',
      parentCapability: 'eth_accounts',
      invoker: 'https://testnet.qwap.xyz',
      date: 1234,
      caveats: [{ type: 'restrictReturnedAccounts', value: ['0x0000000000000000000000000000000000000001'] }],
    });
  });
});
