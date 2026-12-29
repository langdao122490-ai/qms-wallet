// Isolated-world relay between the page provider (MAIN world) and the background service worker.
// The page can only send {method, params}; the background derives the origin from port.sender and
// enforces the provider method whitelist. No wallet internals are exposed here.
const PAGE_CHANNEL = 'qms-page';
const PROVIDER_PORT_NAME = 'qms-provider';
const pendingIds = new Set<string>();
let port: chrome.runtime.Port | null = null;

function targetOrigin(): string {
  return location.origin && location.origin !== 'null' ? location.origin : '*';
}

function postToPage(message: unknown): void {
  window.postMessage(message, targetOrigin());
}

function failPending(code: number, message: string): void {
  for (const id of pendingIds) {
    postToPage({ channel: PAGE_CHANNEL, direction: 'response', id, error: { code, message } });
  }
  pendingIds.clear();
}

function ensurePort(): chrome.runtime.Port | null {
  if (port) return port;
  try {
    const next = chrome.runtime.connect({ name: PROVIDER_PORT_NAME });
    next.onMessage.addListener((msg: unknown) => {
      const m = msg as { type?: string; id?: string; result?: unknown; error?: unknown; event?: string; data?: unknown };
      if (!m || typeof m !== 'object') return;
      if (m.type === 'response' && typeof m.id === 'string') {
        pendingIds.delete(m.id);
        postToPage({ channel: PAGE_CHANNEL, direction: 'response', id: m.id, ...(m.error !== undefined ? { error: m.error } : { result: m.result }) });
      } else if (m.type === 'event' && typeof m.event === 'string') {
        postToPage({ channel: PAGE_CHANNEL, direction: 'event', event: m.event, data: m.data });
      }
    });
    next.onDisconnect.addListener(() => {
      if (port === next) port = null;
      failPending(4900, 'QMS Wallet background disconnected. Please retry.');
    });
    port = next;
    return port;
  } catch {
    return null;
  }
}

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window) return;
  const data = event.data as { channel?: unknown; direction?: unknown; id?: unknown; method?: unknown; params?: unknown } | null;
  if (!data || typeof data !== 'object' || data.channel !== PAGE_CHANNEL || data.direction !== 'request') return;
  if (typeof data.id !== 'string' || typeof data.method !== 'string') return;
  const id = data.id;
  const activePort = ensurePort();
  if (!activePort) {
    postToPage({ channel: PAGE_CHANNEL, direction: 'response', id, error: { code: 4900, message: 'QMS Wallet is unavailable on this page.' } });
    return;
  }
  pendingIds.add(id);
  try {
    activePort.postMessage({ type: 'request', id, method: data.method, params: data.params });
  } catch {
    pendingIds.delete(id);
    postToPage({ channel: PAGE_CHANNEL, direction: 'response', id, error: { code: 4900, message: 'QMS Wallet connection failed.' } });
  }
});
