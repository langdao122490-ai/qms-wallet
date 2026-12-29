import { AppError } from '../shared/errors';
import type { Hex } from '../shared/types';

export class JsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'JsonRpcError';
    this.code = code;
    this.data = data;
  }
}

let requestId = 1;

export async function rpc<T = unknown>(url: string, method: string, params: unknown[] = [], timeoutMs = 25_000): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId++, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new AppError('RPC_UNREACHABLE', `RPC request failed: ${method}`, error instanceof Error ? error.message : String(error));
  }
  const text = await response.text();
  let body: { result?: T; error?: { code?: number; message?: string; data?: unknown } };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    throw new AppError('RPC_BAD_RESPONSE', `RPC returned a non-JSON response (HTTP ${response.status})`, text.slice(0, 200));
  }
  if (body.error) {
    throw new JsonRpcError(Number(body.error.code ?? -32603), String(body.error.message ?? 'RPC error'), body.error.data);
  }
  if (!response.ok) throw new AppError('RPC_BAD_RESPONSE', `RPC returned HTTP ${response.status}`);
  return body.result as T;
}

export function toQuantity(value: bigint | number): Hex {
  const n = typeof value === 'number' ? BigInt(value) : value;
  if (n < 0n) throw new Error('negative quantity');
  return `0x${n.toString(16)}`;
}

export function hexToBigInt(value: string | null | undefined): bigint {
  if (value === null || value === undefined || value === '' || value === '0x') return 0n;
  return BigInt(value);
}

export function rpcErrorMessage(error: unknown): string {
  if (error instanceof JsonRpcError) return error.message;
  if (error instanceof AppError) return error.message;
  return error instanceof Error ? error.message : String(error);
}
