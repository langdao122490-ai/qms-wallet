import { describe, expect, it } from 'vitest';
import { decryptVault, encryptVault, PBKDF2_ITERATIONS, type VaultV1 } from '../../src/background/vault';
import { AppError } from '../../src/shared/errors';

// Public test mnemonic from the Hardhat/Anvil test suite. TEST ONLY — never use for real funds.
const TEST_MNEMONIC = 'test test test test test test test test test test test junk';
const TEST_PASSWORD = 'correct horse battery staple';
const accounts = [{ index: 0, address: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266', name: 'Account 1' }];

async function makeVault(password = TEST_PASSWORD): Promise<VaultV1> {
  return encryptVault({ mnemonic: TEST_MNEMONIC, password, accounts, selectedIndex: 0, backupConfirmed: false, createdAt: '2026-01-01T00:00:00.000Z' });
}

describe('vault encryption', () => {
  it('encrypts with PBKDF2-SHA256 >= 600k and AES-256-GCM, and round-trips', async () => {
    const vault = await makeVault();
    expect(vault.version).toBe(1);
    expect(vault.kdf.name).toBe('pbkdf2-sha256');
    expect(vault.kdf.iterations).toBe(PBKDF2_ITERATIONS);
    expect(vault.kdf.iterations).toBeGreaterThanOrEqual(600_000);
    expect(vault.cipher.name).toBe('aes-256-gcm');
    expect(vault.publicMeta.backupConfirmed).toBe(false);
    expect((await decryptVault(vault, TEST_PASSWORD)).mnemonic).toBe(TEST_MNEMONIC);
  });

  it('never contains the plaintext mnemonic anywhere in serialized vault JSON', async () => {
    const vault = await makeVault();
    const json = JSON.stringify(vault);
    expect(json).not.toContain('junk');
    expect(json).not.toContain(TEST_MNEMONIC);
  });

  it('uses unique salt, IV and vault id per encryption', async () => {
    const a = await makeVault();
    const b = await makeVault();
    expect(a.kdf.salt).not.toBe(b.kdf.salt);
    expect(a.cipher.iv).not.toBe(b.cipher.iv);
    expect(a.vaultId).not.toBe(b.vaultId);
    expect(a.cipher.ciphertext).not.toBe(b.cipher.ciphertext);
  });

  it('rejects a wrong password without returning plaintext', async () => {
    const vault = await makeVault();
    await expect(decryptVault(vault, 'wrong password')).rejects.toMatchObject({ code: 'VAULT_DECRYPT_FAILED' });
  });

  it('rejects empty passwords in decryption', async () => {
    const vault = await makeVault();
    await expect(decryptVault(vault, '')).rejects.toMatchObject({ code: 'INVALID_PASSWORD' });
  });

  it('detects ciphertext tampering (GCM authentication)', async () => {
    const vault = await makeVault();
    const bytes = Buffer.from(vault.cipher.ciphertext, 'base64');
    bytes[0] = (bytes[0] ?? 0) ^ 0x01;
    const tampered: VaultV1 = { ...vault, cipher: { ...vault.cipher, ciphertext: bytes.toString('base64') } };
    await expect(decryptVault(tampered, TEST_PASSWORD)).rejects.toMatchObject({ code: 'VAULT_DECRYPT_FAILED' });
  });

  it('detects AAD tampering via the vault id', async () => {
    const vault = await makeVault();
    const tampered: VaultV1 = { ...vault, vaultId: vault.vaultId.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')) };
    await expect(decryptVault(tampered, TEST_PASSWORD)).rejects.toMatchObject({ code: 'VAULT_DECRYPT_FAILED' });
  });

  it('rejects a lowered KDF iteration count or malformed vault', async () => {
    const vault = await makeVault();
    const weak: VaultV1 = { ...vault, kdf: { ...vault.kdf, iterations: 1000 } };
    await expect(decryptVault(weak, TEST_PASSWORD)).rejects.toMatchObject({ code: 'VAULT_CORRUPT' });
    await expect(decryptVault({ version: 2 } as unknown as VaultV1, TEST_PASSWORD)).rejects.toMatchObject({ code: 'VAULT_CORRUPT' });
  });

  it('enforces minimum password length', async () => {
    await expect(encryptVault({ mnemonic: TEST_MNEMONIC, password: 'short', accounts, selectedIndex: 0, backupConfirmed: false })).rejects.toBeInstanceOf(AppError);
  });

  it('keeps public metadata separate from the encrypted secret', async () => {
    const vault = await makeVault();
    // Names are public metadata; changing them does not require re-decrypting for the test.
    const renamed: VaultV1 = { ...vault, publicMeta: { ...vault.publicMeta, accounts: [{ ...accounts[0]!, name: 'Renamed' }] } };
    const secret = await decryptVault(renamed, TEST_PASSWORD);
    expect(secret.mnemonic).toBe(TEST_MNEMONIC);
    expect(renamed.publicMeta.accounts[0]!.name).toBe('Renamed');
  });
});
