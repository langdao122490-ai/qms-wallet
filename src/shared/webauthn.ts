// Minimal WebAuthn/CBOR helpers for passkey registration parsing (no remote or native dependencies).

export function b64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function b64UrlDecode(text: string): Uint8Array {
  const normalized = text.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function bytesToHex(bytes: Uint8Array): `0x${string}` {
  return `0x${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) { out.set(p, offset); offset += p.length; }
  return out;
}

// ---- Minimal CBOR decoder (definite lengths only; enough for WebAuthn attestationObject/COSE keys) ----
class CborReader {
  constructor(readonly data: Uint8Array) {}
  pos = 0;
  private readUint(ai: number): number {
    if (ai < 24) return ai;
    if (ai === 24) return this.take(1)[0] as number;
    if (ai === 25) { const b = this.take(2); return ((b[0] as number) << 8) | (b[1] as number); }
    if (ai === 26) { const b = this.take(4); return ((b[0] as number) << 24) | ((b[1] as number) << 16) | ((b[2] as number) << 8) | (b[3] as number); }
    if (ai === 27) { const b = this.take(8); return b.reduce((n, x) => n * 256 + x, 0); }
    throw new Error('Unsupported CBOR additional info');
  }
  private take(n: number): Uint8Array {
    if (this.pos + n > this.data.length) throw new Error('CBOR truncated');
    const out = this.data.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  read(depth = 0): unknown {
    if (depth > 16) throw new Error('CBOR too deep');
    const initial = this.take(1)[0] as number;
    const major = initial >> 5;
    const value = this.readUint(initial & 0x1f);
    switch (major) {
      case 0: return value;
      case 1: return -1 - value;
      case 2: return this.take(value);
      case 3: return new TextDecoder().decode(this.take(value));
      case 4: { const arr: unknown[] = []; for (let i = 0; i < value; i++) arr.push(this.read(depth + 1)); return arr; }
      case 5: { const map = new Map<unknown, unknown>(); for (let i = 0; i < value; i++) { const k = this.read(depth + 1); const v = this.read(depth + 1); map.set(k, v); } return map; }
      case 6: return this.read(depth + 1); // tag: ignore wrapper
      case 7:
        if (value === 20) return false;
        if (value === 21) return true;
        if (value === 22 || value === 23) return null;
        return value;
      default: throw new Error('Unsupported CBOR major type');
    }
  }
}

export interface ParsedAttestation {
  rpIdHash: Uint8Array;
  flags: number;
  signCount: number;
  credentialId: Uint8Array;
  x: Uint8Array;
  y: Uint8Array;
}

/** Parses a WebAuthn attestationObject (CBOR) and its authData/COSE key into a P-256 public key. */
export function parseAttestationObject(attestationObject: Uint8Array): ParsedAttestation {
  const top = new CborReader(attestationObject).read();
  if (!(top instanceof Map)) throw new Error('Invalid attestation object');
  const authData = top.get('authData');
  if (!(authData instanceof Uint8Array) || authData.length < 37) throw new Error('authData missing');
  const rpIdHash = authData.slice(0, 32);
  const flags = authData[32] as number;
  const signCount = ((authData[33] as number) << 24) | ((authData[34] as number) << 16) | ((authData[35] as number) << 8) | (authData[36] as number);
  if ((flags & 0x40) === 0) throw new Error('Attestation does not contain a credential public key');
  let offset = 37 + 16; // skip aaguid
  if (offset + 2 > authData.length) throw new Error('authData truncated');
  const credIdLen = ((authData[offset] as number) << 8) | (authData[offset + 1] as number);
  offset += 2;
  if (offset + credIdLen > authData.length) throw new Error('credential id truncated');
  const credentialId = authData.slice(offset, offset + credIdLen);
  offset += credIdLen;
  const coseReader = new CborReader(authData.slice(offset));
  const cose = coseReader.read();
  if (!(cose instanceof Map)) throw new Error('Invalid COSE key');
  const kty = cose.get(1);
  const alg = cose.get(3);
  const crv = cose.get(-1);
  const x = cose.get(-2);
  const y = cose.get(-3);
  if (kty !== 2 || alg !== -7 || crv !== 1 || !(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) {
    throw new Error('Credential public key is not ES256/P-256');
  }
  return { rpIdHash, flags, signCount, credentialId, x, y };
}

/** Verifies the creation clientDataJSON and returns nothing or throws. */
export function verifyCreationClientData(clientDataJSON: Uint8Array, expectedChallenge: string, expectedOrigin: string): void {
  const parsed = JSON.parse(new TextDecoder().decode(clientDataJSON)) as { type?: string; challenge?: string; origin?: string };
  if (parsed.type !== 'webauthn.create') throw new Error('Unexpected WebAuthn ceremony type');
  if (parsed.challenge !== expectedChallenge) throw new Error('WebAuthn challenge mismatch');
  if (parsed.origin !== expectedOrigin) throw new Error('WebAuthn origin mismatch');
}

/** Converts a DER-encoded P-256 signature to fixed 32-byte r and s hex. */
export function parseDerSignature(der: Uint8Array): { r: `0x${string}`; s: `0x${string}` } {
  let o = 0;
  if (der[o++] !== 0x30) throw new Error('Invalid DER signature');
  let seqLen = der[o++] as number;
  if (seqLen & 0x80) { const n = seqLen & 0x7f; seqLen = 0; for (let i = 0; i < n; i++) seqLen = (seqLen << 8) | (der[o++] as number); }
  if (der[o++] !== 0x02) throw new Error('Invalid DER signature (r)');
  const rLen = der[o++] as number;
  let r = der.slice(o, o + rLen); o += rLen;
  if (der[o++] !== 0x02) throw new Error('Invalid DER signature (s)');
  const sLen = der[o++] as number;
  let s = der.slice(o, o + sLen);
  while (r.length > 32 && r[0] === 0) r = r.slice(1);
  while (s.length > 32 && s[0] === 0) s = s.slice(1);
  if (r.length > 32 || s.length > 32) throw new Error('Invalid P-256 signature size');
  return { r: bytesToHex(concatBytes(new Uint8Array(32 - r.length), r)), s: bytesToHex(concatBytes(new Uint8Array(32 - s.length), s)) };
}
