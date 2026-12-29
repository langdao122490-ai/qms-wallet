import punycode from 'punycode';
import type { PhishingResult, WarningItem } from './types';

/** Brands and official domains that impostors commonly imitate. Keep this list versioned and local. */
export const PROTECTED_DOMAINS = [
  'qms.finance',
  'qmsscan.io',
  'metamask.io',
  'walletconnect.com',
  'uniswap.org',
  'ethereum.org',
  'etherscan.io',
  'coinbase.com',
  'binance.com',
] as const;

/** Common Cyrillic/Greek lookalikes mapped to their Latin skeleton. */
const CONFUSABLES: Record<string, string> = {
  // Cyrillic
  а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
  і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ԛ: 'q', ԝ: 'w', һ: 'h', ӏ: 'l', ь: 'b', г: 'r', п: 'n', и: 'u',
  // Greek
  α: 'a', β: 'b', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ζ: 'z', η: 'n', μ: 'u',
  // Latin extensions / digits
  '0': 'o', '1': 'l', '3': 'e', '5': 's', '7': 't', 'ø': 'o', 'ł': 'l', 'đ': 'd', 'ı': 'i',
};

function decodeHost(host: string): { decoded: string; punycodeFailed: boolean; hadPunycode: boolean } {
  let decoded = host;
  let punycodeFailed = false;
  let hadPunycode = false;
  try {
    decoded = host
      .split('.')
      .map((label) => {
        if (label.startsWith('xn--')) {
          hadPunycode = true;
          return punycode.decode(label.slice(4));
        }
        return label;
      })
      .join('.');
  } catch {
    punycodeFailed = true;
    decoded = host;
  }
  return { decoded, punycodeFailed, hadPunycode };
}

export function toSkeleton(host: string): string {
  const lower = host.toLowerCase();
  let out = '';
  for (const ch of lower) out += CONFUSABLES[ch] ?? ch;
  return out;
}

function isIpHost(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, '');
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(bare) || bare.includes(':');
}

function isOfficial(host: string, protectedDomain: string): boolean {
  return host === protectedDomain || host.endsWith(`.${protectedDomain}`);
}

export function checkPhishing(originOrUrl: string): PhishingResult {
  let url: URL;
  try {
    url = new URL(originOrUrl);
  } catch {
    return {
      origin: originOrUrl,
      host: originOrUrl,
      displayHost: originOrUrl,
      skeleton: '',
      level: 'block',
      warnings: [{ code: 'DOMAIN_INSECURE', severity: 'danger', params: { origin: originOrUrl } }],
    };
  }
  const origin = url.origin;
  const host = url.hostname.toLowerCase();
  const decoded = decodeHost(host);
  const skeleton = toSkeleton(decoded.decoded);
  const warnings: WarningItem[] = [];

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    warnings.push({ code: 'DOMAIN_INSECURE', severity: 'danger', params: { origin } });
  }
  const ip = isIpHost(host);
  if (ip) warnings.push({ code: 'DOMAIN_IP', severity: 'warn', params: { host } });

  if (decoded.hadPunycode) {
    warnings.push({
      code: 'DOMAIN_PUNYCODE',
      severity: 'warn',
      params: { host, decoded: decoded.decoded },
    });
  }
  if (decoded.punycodeFailed) {
    warnings.push({ code: 'DOMAIN_PUNYCODE', severity: 'danger', params: { host, decoded: host } });
  }

  const labels = decoded.decoded.split('.');
  const mixed = labels.some((label) => {
    const hasAsciiLetter = /[a-z]/i.test(label);
    const nonAscii = [...label].filter((c) => c.charCodeAt(0) > 127);
    if (nonAscii.length === 0) return false;
    const hasNonAsciiLetter = nonAscii.some((c) => /\p{L}/u.test(c));
    const hasKnownConfusable = nonAscii.some((c) => CONFUSABLES[c.toLowerCase()] !== undefined);
    // Latin + another script in one label, or any known lookalike character, is high risk.
    return (hasAsciiLetter && hasNonAsciiLetter) || hasKnownConfusable;
  });
  if (mixed && !decoded.punycodeFailed) {
    warnings.push({
      code: 'DOMAIN_MIXED_SCRIPT',
      severity: 'danger',
      params: { host, decoded: decoded.decoded },
    });
  }

  if (!ip) {
    const collapsedSkeleton = skeleton.replace(/[^a-z0-9]/g, '');
    const hostBody = skeleton.split('.').slice(0, -1).join('').replace(/[^a-z0-9]/g, '');
    for (const protectedDomain of PROTECTED_DOMAINS) {
      if (isOfficial(decoded.decoded, protectedDomain) || isOfficial(host, protectedDomain)) continue;
      const protectedSkeleton = toSkeleton(protectedDomain);
      const collapsedProtected = protectedSkeleton.replace(/[^a-z0-9]/g, '');
      const exactSkeletonMatch = skeleton === protectedSkeleton || skeleton.endsWith(`.${protectedSkeleton}`);
      // Catches qms-finance.com, qmsfinance.xyz and app-qms.finance: host body without TLD matches the protected brand
      // (including the protected TLD text as part of the brand) or ends with it after removing separators.
      const separatorLookalike = collapsedSkeleton === collapsedProtected || hostBody === collapsedProtected || hostBody.endsWith(collapsedProtected);
      // Deceptive subdomains such as qms.finance.evil.com embed the official name but are not under it.
      const embeddedOfficial = [host, decoded.decoded].some((h) => h.includes(protectedDomain));
      if (exactSkeletonMatch || separatorLookalike || embeddedOfficial) {
        warnings.push({
          code: 'DOMAIN_LOOKALIKE',
          severity: 'danger',
          params: { host, decoded: decoded.decoded, official: protectedDomain },
        });
        break;
      }
    }
  }

  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(host)) {
    warnings.push({ code: 'DOMAIN_INSECURE', severity: 'warn', params: { origin } });
  }

  const level: PhishingResult['level'] = warnings.some((w) => w.severity === 'danger') ? 'block' : warnings.length ? 'warn' : 'ok';
  return {
    origin,
    host,
    displayHost: decoded.decoded,
    skeleton,
    level,
    warnings,
  };
}
