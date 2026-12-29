import type { AccountMeta } from '../shared/types';
import { AppError } from '../shared/errors';

export const PBKDF2_ITERATIONS = 600_000;
export const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 256;

export interface VaultV1 {
  version: 1;
  vaultId: string;
  kdf: { name: 'pbkdf2-sha256'; iterations: number; salt: string };
  cipher: { name: 'aes-256-gcm'; iv: string; ciphertext: string };
  /** Public, non-secret metadata. Account addresses are re-derived and checked against the seed on every unlock. */
  publicMeta: {
    accounts: AccountMeta[];
    selectedIndex: number;
    backupConfirmed: boolean;
  };
  createdAt: string;
  updatedAt: string;
}

export interface VaultSecret {
  mnemonic: string;
}

interface EncryptInput {
  mnemonic: string;
  password: string;
  accounts: AccountMeta[];
  selectedIndex: number;
  backupConfirmed: boolean;
  createdAt?: string;
}

function getCrypto(): Crypto {
  if (typeof globalThis.crypto === 'undefined' || !globalThis.crypto.subtle) {
    throw new AppError('CRYPTO_UNAVAILABLE', 'WebCrypto is not available in this environment');
  }
  return globalThis.crypto;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    throw new AppError('VAULT_CORRUPT', 'Vault data is corrupted');
  }
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  getCrypto().getRandomValues(bytes);
  return bytes;
}

function vaultAad(vaultId: string): Uint8Array {
  return new TextEncoder().encode(`qms-wallet:vault:v1:${vaultId}`);
}

export function assertPasswordPolicy(password: string): void {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw new AppError('WEAK_PASSWORD', `Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }
  if (password.length > MAX_PASSWORD_LENGTH) throw new AppError('WEAK_PASSWORD', 'Password is too long');
}

async function deriveAesKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const subtle = getCrypto().subtle;
  const baseKey = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function encryptVault(input: EncryptInput): Promise<VaultV1> {
  assertPasswordPolicy(input.password);
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const vaultId = [...randomBytes(16)].map((b) => b.toString(16).padStart(2, '0')).join('');
  const key = await deriveAesKey(input.password, salt, PBKDF2_ITERATIONS);
  const plaintext = JSON.stringify({ mnemonic: input.mnemonic } satisfies VaultSecret);
  const ciphertext = await getCrypto().subtle.encrypt(
    { name: 'AES-GCM', iv: iv as BufferSource, additionalData: vaultAad(vaultId) as BufferSource },
    key,
    new TextEncoder().encode(plaintext),
  );
  const now = new Date().toISOString();
  return {
    version: 1,
    vaultId,
    kdf: { name: 'pbkdf2-sha256', iterations: PBKDF2_ITERATIONS, salt: bytesToBase64(salt) },
    cipher: { name: 'aes-256-gcm', iv: bytesToBase64(iv), ciphertext: bytesToBase64(new Uint8Array(ciphertext)) },
    publicMeta: {
      accounts: input.accounts.map((a) => ({ ...a })),
      selectedIndex: input.selectedIndex,
      backupConfirmed: input.backupConfirmed,
    },
    createdAt: input.createdAt ?? now,
    updatedAt: now,
  };
}

function assertVaultShape(vault: unknown): asserts vault is VaultV1 {
  if (!vault || typeof vault !== 'object') throw new AppError('VAULT_CORRUPT', 'Vault data is corrupted');
  const v = vault as Partial<VaultV1>;
  if (
    v.version !== 1 ||
    typeof v.vaultId !== 'string' ||
    v.kdf?.name !== 'pbkdf2-sha256' ||
    typeof v.kdf.iterations !== 'number' ||
    v.kdf.iterations < PBKDF2_ITERATIONS ||
    typeof v.kdf.salt !== 'string' ||
    v.cipher?.name !== 'aes-256-gcm' ||
    typeof v.cipher.iv !== 'string' ||
    typeof v.cipher.ciphertext !== 'string' ||
    !v.publicMeta ||
    !Array.isArray(v.publicMeta.accounts)
  ) {
    throw new AppError('VAULT_CORRUPT', 'Vault data is corrupted');
  }
}

export async function decryptVault(vault: VaultV1, password: string): Promise<VaultSecret> {
  assertVaultShape(vault);
  if (typeof password !== 'string' || password.length === 0) throw new AppError('INVALID_PASSWORD', 'Invalid password');
  const salt = base64ToBytes(vault.kdf.salt);
  const iv = base64ToBytes(vault.cipher.iv);
  const ciphertext = base64ToBytes(vault.cipher.ciphertext);
  try {
    const key = await deriveAesKey(password, salt, vault.kdf.iterations);
    const plaintext = await getCrypto().subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: vaultAad(vault.vaultId) as BufferSource },
      key,
      ciphertext as BufferSource,
    );
    const parsed = JSON.parse(new TextDecoder().decode(plaintext)) as Partial<VaultSecret>;
    if (!parsed || typeof parsed.mnemonic !== 'string') throw new AppError('VAULT_CORRUPT', 'Vault data is corrupted');
    return { mnemonic: parsed.mnemonic };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('VAULT_DECRYPT_FAILED', 'Invalid password or corrupted vault');
  }
}
