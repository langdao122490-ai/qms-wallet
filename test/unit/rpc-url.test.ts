import { describe, expect, it } from 'vitest';
import { validateRpcUrl } from '../../src/shared/rpc-url';

describe('custom RPC URL validation', () => {
  it('accepts HTTPS URLs and preserves query parameters (for example a dRPC key)', () => {
    const r = validateRpcUrl('https://lb.drpc.org/ogrpc?network=qms-testnet&dkey=abc123');
    expect(r.ok).toBe(true);
    expect(r.normalizedUrl).toBe('https://lb.drpc.org/ogrpc?network=qms-testnet&dkey=abc123');
    expect(r.originPattern).toBe('https://lb.drpc.org/*');
  });

  it('allows plain HTTP only on loopback hosts', () => {
    for (const url of ['http://localhost:8545/rpc', 'http://127.0.0.1:8545/rpc', 'http://[::1]:8545/rpc']) {
      const r = validateRpcUrl(url);
      expect(r.ok, url).toBe(true);
      expect(r.originPattern).toMatch(/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])\/\*$/);
    }
  });

  it('rejects insecure remote HTTP, non-HTTP schemes and credentials', () => {
    expect(validateRpcUrl('http://rpc.example.com').error).toBe('RPC_URL_INSECURE');
    expect(validateRpcUrl('ws://rpc.example.com').error).toBe('RPC_URL_SCHEME');
    expect(validateRpcUrl('ftp://rpc.example.com').error).toBe('RPC_URL_SCHEME');
    expect(validateRpcUrl('https://user:pass@rpc.example.com').error).toBe('RPC_URL_CREDENTIALS');
  });

  it('rejects fragments, empty values, overlong values and malformed URLs', () => {
    expect(validateRpcUrl('https://rpc.example.com#frag').error).toBe('RPC_URL_INVALID');
    expect(validateRpcUrl('').error).toBe('RPC_URL_INVALID');
    expect(validateRpcUrl('not a url').error).toBe('RPC_URL_INVALID');
    expect(validateRpcUrl('https://rpc.example.com/' + 'a'.repeat(2100)).error).toBe('RPC_URL_INVALID');
  });
});
