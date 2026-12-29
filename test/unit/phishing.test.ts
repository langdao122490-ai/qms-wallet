import { beforeAll, describe, expect, it } from 'vitest';
import punycode from 'punycode';
import { checkPhishing, toSkeleton } from '../../src/shared/phishing';

let cyrillicApple = '';
beforeAll(() => {
  // Cyrillic "аpple.com" lookalike produced via punycode, as a browser URL parser would expose it.
  cyrillicApple = `https://${punycode.toASCII('аpple.com')}`;
});

describe('phishing / lookalike domain checks', () => {
  it('accepts official QMS domains', () => {
    for (const origin of ['https://qms.finance', 'https://app.qms.finance', 'https://testnet.qmsscan.io']) {
      const r = checkPhishing(origin);
      expect(r.level, origin).toBe('ok');
      expect(r.warnings).toHaveLength(0);
    }
  });

  it('blocks separator lookalikes of protected brands', () => {
    for (const origin of ['https://qms-finance.com', 'https://qmsfinance.xyz', 'https://app-qms.finance.evil.example']) {
      const r = checkPhishing(origin);
      expect(r.level, origin).toBe('block');
      expect(r.warnings.some((w) => w.code === 'DOMAIN_LOOKALIKE')).toBe(true);
    }
  });

  it('blocks deceptive subdomains embedding an official domain', () => {
    const r = checkPhishing('https://qms.finance.login.evil.example');
    expect(r.level).toBe('block');
    expect(r.warnings.some((w) => w.code === 'DOMAIN_LOOKALIKE')).toBe(true);
  });

  it('flags punycode and decodes it for display', () => {
    const r = checkPhishing(cyrillicApple);
    expect(r.host.startsWith('xn--')).toBe(true);
    expect(r.displayHost).toBe('аpple.com');
    expect(r.level).toBe('block');
    expect(r.warnings.some((w) => w.code === 'DOMAIN_PUNYCODE')).toBe(true);
    expect(r.warnings.some((w) => w.code === 'DOMAIN_MIXED_SCRIPT')).toBe(true);
  });

  it('maps confusable characters into a Latin skeleton', () => {
    expect(toSkeleton('аpple.com')).toBe('apple.com');
    expect(toSkeleton('qmѕ.finance')).toBe('qms.finance');
    expect(checkPhishing('https://qmѕ.finance').level).toBe('block');
  });

  it('warns on raw IP addresses and plain HTTP', () => {
    const ip = checkPhishing('http://192.168.1.20:8545');
    expect(ip.level).toBe('warn');
    expect(ip.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(['DOMAIN_IP', 'DOMAIN_INSECURE']));
    expect(checkPhishing('http://localhost:3000').level).toBe('ok');
    expect(checkPhishing('http://example.com').warnings.some((w) => w.code === 'DOMAIN_INSECURE')).toBe(true);
  });

  it('does not classify ordinary unrelated sites as lookalikes', () => {
    expect(checkPhishing('https://app.uniswap.org').level).toBe('ok');
    expect(checkPhishing('https://example.com').level).toBe('ok');
  });
});
