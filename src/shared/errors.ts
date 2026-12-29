export class AppError extends Error {
  readonly code: string;
  readonly data?: unknown;

  constructor(code: string, message?: string, data?: unknown) {
    super(message ?? code);
    this.name = 'AppError';
    this.code = code;
    this.data = data;
  }
}

export function errorToJSON(error: unknown): { code: string; message: string; data?: unknown } {
  if (error instanceof AppError) return { code: error.code, message: error.message, data: error.data };
  if (error && typeof error === 'object' && 'code' in error && 'message' in error) {
    return {
      code: String((error as { code?: unknown }).code ?? 'INTERNAL_ERROR'),
      message: String((error as { message?: unknown }).message ?? 'Internal error'),
      data: (error as { data?: unknown }).data,
    };
  }
  return { code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : 'Internal error' };
}

/** EIP-1193 / JSON-RPC error with a numeric code for dApp responses. */
export class ProviderError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.data = data;
  }
}

export const PROVIDER_ERRORS = {
  userRejected: () => new ProviderError(4001, 'User rejected the request.'),
  unauthorized: (message = 'The requested account and/or method has not been authorized by the user.') =>
    new ProviderError(4100, message),
  unsupported: (message = 'The requested method and/or account has not been authorized by the user.') =>
    new ProviderError(4200, message),
  disconnected: (message = 'The provider is disconnected from all chains.') => new ProviderError(4900, message),
  chainDisconnected: (message = 'The provider is not connected to the requested chain.') => new ProviderError(4901, message),
  unrecognizedChain: (message = 'Unrecognized chain ID.') => new ProviderError(4902, message),
  unsupportedMethod: (method: string) => new ProviderError(4200, `Unsupported method: ${method}`),
  invalidParams: (message = 'Invalid method parameters.') => new ProviderError(-32602, message),
  internal: (message = 'Internal error.') => new ProviderError(-32603, message),
  requestPending: (message = 'A request is already pending for this site.') => new ProviderError(-32002, message),
  resourceUnavailable: (message = 'Resource unavailable.') => new ProviderError(-32002, message),
  transactionRejected: (message = 'Transaction rejected.') => new ProviderError(-32000, message),
} as const;
