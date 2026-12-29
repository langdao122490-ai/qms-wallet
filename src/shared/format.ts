import { formatEther, formatGwei, getAddress, isAddress, parseEther, parseUnits } from 'viem';

export function shortAddress(address: string | null | undefined, head = 6, tail = 4): string {
  if (!address) return '';
  if (address.length <= head + tail + 2) return address;
  return `${address.slice(0, head)}…${address.slice(-tail)}`;
}

export function checksumAddress(address: string): string {
  return isAddress(address) ? getAddress(address) : address;
}

export function formatAssetAmount(wei: string | bigint, maxFraction = 6): string {
  const raw = formatEther(typeof wei === 'string' ? BigInt(wei || '0') : wei);
  const [whole, frac = ''] = raw.split('.');
  if (!frac || /^0*$/.test(frac)) return whole ?? '0';
  const trimmed = frac.slice(0, maxFraction).replace(/0+$/, '');
  if (!trimmed) return `<0.${'0'.repeat(Math.max(0, maxFraction - 1))}1`;
  return `${whole}.${trimmed}`;
}

export function formatGweiAmount(wei: string | bigint, maxFraction = 4): string {
  const raw = formatGwei(typeof wei === 'string' ? BigInt(wei || '0') : wei);
  const [whole, frac = ''] = raw.split('.');
  if (!frac) return whole ?? '0';
  const trimmed = frac.slice(0, maxFraction).replace(/0+$/, '');
  return trimmed ? `${whole}.${trimmed}` : (whole ?? '0');
}

export function formatGweiWithUnit(wei: string | bigint): string {
  return `${formatGweiAmount(wei, 4)} gwei`;
}

export function parseDecimalAmount(value: string, decimals = 18): bigint {
  const trimmed = value.trim();
  if (!trimmed) throw new Error('amount is empty');
  if (!/^\d+(\.\d+)?$/.test(trimmed)) throw new Error('amount must be a positive decimal number');
  const fraction = trimmed.split('.')[1] ?? '';
  if (fraction.length > decimals) throw new Error(`at most ${decimals} decimal places are supported`);
  const parsed = decimals === 18 ? parseEther(trimmed) : parseUnits(trimmed, decimals);
  if (parsed <= 0n) throw new Error('amount must be greater than zero');
  return parsed;
}

export function parseGweiToWei(value: string): bigint {
  const trimmed = value.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) throw new Error('fee must be a non-negative decimal gwei value');
  if ((trimmed.split('.')[1] ?? '').length > 9) throw new Error('gwei supports at most 9 decimal places');
  return parseUnits(trimmed, 9);
}

export function formatTimestamp(ms: number | string, locale: string): string {
  const d = new Date(typeof ms === 'string' && /^\d+$/.test(ms) ? Number(ms) : ms);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
}

export function toHexQuantity(value: bigint | number): `0x${string}` {
  return `0x${BigInt(value).toString(16)}`;
}

export function safeJsonStringify(value: unknown, maxLength = 4000): string {
  try {
    const text = JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2);
    return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
  } catch {
    return String(value);
  }
}

export function hexToUtf8OrHex(hex: string): string {
  if (!/^0x([0-9a-fA-F]{2})*$/.test(hex)) return hex;
  try {
    const bytes = new Uint8Array((hex.length - 2) / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(2 + i * 2, 4 + i * 2), 16);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    // Only show as text if it is printable and not full of control characters.
    if (/^[\P{Cc}\P{Cf}]*$/u.test(text)) return text;
  } catch {
    /* fall through */
  }
  return hex;
}
