import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { estimatePQVerificationOverhead, getPublishedPQScheme, PQ_SCHEME_STATUS } from '../../packages/sdk/src/index';

const root = path.resolve(__dirname, '..', '..');

describe('M4 PQ fee hook (generic only; no QMS parameters)', () => {
  // Synthetic numbers below are arbitrary test inputs, NOT QMS scheme parameters or predictions.
  it('accounts for large signature/public-key calldata plus verification gas using caller inputs', () => {
    const result = estimatePQVerificationOverhead({
      signatureBytes: 4096,
      publicKeyBytes: 2048,
      calldataGasPerByte: 16n,
      verificationGas: 2_500_000n,
      otherUserOpGas: 5_000n,
    });
    expect(result.schemeStatus).toBe(PQ_SCHEME_STATUS);
    expect(result.calldataGas).toBe(98_304n);
    expect(result.verificationGas).toBe(2_500_000n);
    expect(result.totalAdditionalGas).toBe(2_603_304n);
    expect(result.note).toMatch(/not yet published/i);
  });

  it('rejects negative or non-integer inputs instead of inventing defaults', () => {
    expect(() => estimatePQVerificationOverhead({ signatureBytes: -1, publicKeyBytes: 0, calldataGasPerByte: 16n, verificationGas: 1n })).toThrow();
    expect(() => estimatePQVerificationOverhead({ signatureBytes: 1.5, publicKeyBytes: 0, calldataGasPerByte: 16n, verificationGas: 1n })).toThrow();
    expect(() => estimatePQVerificationOverhead({ signatureBytes: 1, publicKeyBytes: 1, calldataGasPerByte: 16n, verificationGas: -1n })).toThrow();
  });

  it('has no published QMS PQ scheme and throws rather than fabricating one', () => {
    expect(PQ_SCHEME_STATUS).toBe('awaiting-qms-specification');
    expect(() => getPublishedPQScheme()).toThrow(/awaiting-qms-specification/i);
  });
});

describe('M4 Solidity interface and stub placeholders', () => {
  it('contains no hardcoded algorithm names or precompile addresses', () => {
    const dir = path.join(root, 'packages', 'contracts', 'src', 'm4');
    const text = fs.readdirSync(dir).filter((f) => f.endsWith('.sol')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
    const forbidden = [/ml[-_ ]?dsa/i, /dilithium/i, /sphincs/i, /falcon/i, /0x0000000000000000000000000000000000000100/i, /\b0x100\b/i];
    for (const re of forbidden) expect(text, String(re)).not.toMatch(re);
    expect(text).toMatch(/interface IPQVerifier is ISignatureVerifier/);
    expect(text).toMatch(/function schemeId\(\)/);
    expect(text).toMatch(/function verify\(bytes32 digest, bytes calldata publicKey, bytes calldata signature\)/);
  });

  it('provides a reverting placeholder verifier and an empty-scheme registry interface', () => {
    const stub = JSON.parse(fs.readFileSync(path.join(root, 'packages', 'contracts', 'artifacts', 'm4', 'PQVerifierStub.json'), 'utf8'));
    const registry = JSON.parse(fs.readFileSync(path.join(root, 'packages', 'contracts', 'artifacts', 'm4', 'PQVerifierRegistry.json'), 'utf8'));
    const stubErrors = stub.abi.filter((x: { type: string }) => x.type === 'error').map((x: { name: string }) => x.name);
    const stubFns = stub.abi.filter((x: { type: string }) => x.type === 'function').map((x: { name: string }) => x.name);
    expect(stubErrors).toContain('PQ_NOT_CONFIGURED');
    expect(stubFns).toEqual(expect.arrayContaining(['schemeId', 'verify', 'validate']));
    const registryFns = registry.abi.filter((x: { type: string }) => x.type === 'function').map((x: { name: string }) => x.name);
    expect(registryFns).toEqual(expect.arrayContaining(['registerVerifier', 'removeVerifier', 'verifierOf', 'isRegistered']));
    expect(registry.bytecode).toMatch(/^0x[0-9a-f]+$/i);
    const index = JSON.parse(fs.readFileSync(path.join(root, 'packages', 'contracts', 'artifacts', 'm4', 'index.json'), 'utf8'));
    expect(index.status).toMatch(/interface-only/i);
  });
});
