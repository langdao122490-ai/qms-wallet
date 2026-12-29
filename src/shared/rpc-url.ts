export type RpcUrlError = 'RPC_URL_INVALID' | 'RPC_URL_SCHEME' | 'RPC_URL_INSECURE' | 'RPC_URL_CREDENTIALS';

export interface RpcUrlCheck {
  ok: boolean;
  normalizedUrl?: string;
  originPattern?: string;
  error?: RpcUrlError;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/**
 * Validate a user-supplied RPC URL. HTTPS is required except for loopback development endpoints.
 * Query strings are allowed because providers such as dRPC may carry an API key in the URL; the key is
 * stored locally and must never be logged. Credentials in the URL and fragments are rejected.
 */
export function validateRpcUrl(input: string): RpcUrlCheck {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw || raw.length > 2048) return { ok: false, error: 'RPC_URL_INVALID' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: 'RPC_URL_INVALID' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: 'RPC_URL_SCHEME' };
  if (url.username || url.password) return { ok: false, error: 'RPC_URL_CREDENTIALS' };
  if (url.hash) return { ok: false, error: 'RPC_URL_INVALID' };
  if (!url.hostname) return { ok: false, error: 'RPC_URL_INVALID' };
  const isLocal = url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname.toLowerCase());
  if (url.protocol === 'http:' && !isLocal) return { ok: false, error: 'RPC_URL_INSECURE' };
  return {
    ok: true,
    normalizedUrl: url.toString(),
    // Chrome host permission match patterns omit the port and match every port on that host.
    originPattern: `${url.protocol}//${url.hostname}/*`,
  };
}
