import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { b64UrlDecode, b64UrlEncode, parseDerSignature } from '../../src/shared/webauthn';

describe('WebAuthn helpers', () => {
  it('round-trips base64url without padding for a 32-byte challenge', () => {
    const bytes = new Uint8Array(32).map((_, i) => (i * 37 + 11) & 0xff);
    const text = b64UrlEncode(bytes);
    expect(text).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect([...b64UrlDecode(text)]).toEqual([...bytes]);
  });

  it('parses DER-encoded P-256 signatures into fixed-size r and s', () => {
    const { privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const message = Buffer.from('qms-webauthn-test');
    const der = crypto.sign('sha256', message, { key: privateKey, dsaEncoding: 'der' });
    const raw = crypto.sign('sha256', message, { key: privateKey, dsaEncoding: 'ieee-p1363' });
    // ECDSA is randomized, so verify the parser against the same DER signature by re-encoding it locally.
    const parsed = parseDerSignature(new Uint8Array(der));
    expect(parsed.r).toMatch(/^0x[0-9a-f]{64}$/);
    expect(parsed.s).toMatch(/^0x[0-9a-f]{64}$/);
    // Rebuild the DER signature from parsed r/s and ask Node to verify it.
    const r = Buffer.from(parsed.r.slice(2), 'hex');
    const s = Buffer.from(parsed.s.slice(2), 'hex');
    const trim = (b: Buffer) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; const t = b.subarray(i); return t[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), t]) : t; };
    const rEnc = trim(r), sEnc = trim(s);
    const rebuilt = Buffer.concat([Buffer.from([0x30, 4 + rEnc.length + sEnc.length, 0x02, rEnc.length]), rEnc, Buffer.from([0x02, sEnc.length]), sEnc]);
    expect(crypto.verify('sha256', message, { key: crypto.createPublicKey(privateKey), dsaEncoding: 'der' }, rebuilt)).toBe(true);
    expect(raw.length).toBe(64);
  });

  it('rejects non-DER input', () => {
    expect(() => parseDerSignature(new Uint8Array([1, 2, 3]))).toThrow();
  });
});
