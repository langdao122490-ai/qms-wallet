/* eslint-disable @typescript-eslint/no-explicit-any */
// Runs in the page's MAIN world at document_start. It never has access to chrome.* APIs.
(() => {
  type Listener = (...args: any[]) => void;
  interface PendingCall {
    resolve: (value: any) => void;
    reject: (error: unknown) => void;
  }

  class ProviderRpcError extends Error {
    code: number;
    data?: unknown;
    constructor(code: number, message: string, data?: unknown) {
      super(message);
      this.name = 'ProviderRpcError';
      this.code = code;
      this.data = data;
    }
  }

  const PAGE_CHANNEL = 'qms-page';
  const listeners = new Map<string, Set<Listener>>();
  const pendingCalls = new Map<string, PendingCall>();
  let nextId = 1;
  let chainId: string | null = null;
  let selectedAddress: string | null = null;

  function emit(event: string, ...args: any[]): void {
    const set = listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(...args);
      } catch {
        /* EIP-1193: listener errors must not break other listeners */
      }
    }
  }

  function randomId(): string {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  interface QmsProvider {
    isQmsWallet: boolean;
    readonly chainId: string | null;
    readonly selectedAddress: string | null;
    isConnected(): boolean;
    on(event: string, listener: Listener): QmsProvider;
    removeListener(event: string, listener: Listener): QmsProvider;
    once(event: string, listener: Listener): QmsProvider;
    request(args: { method: string; params?: unknown }): Promise<any>;
  }

  const provider: QmsProvider = {
    isQmsWallet: true,
    get chainId(): string | null {
      return chainId;
    },
    get selectedAddress(): string | null {
      return selectedAddress;
    },
    isConnected(): boolean {
      return true;
    },
    on(event: string, listener: Listener): typeof provider {
      if (typeof listener !== 'function') throw new Error('listener must be a function');
      let set = listeners.get(event);
      if (!set) {
        set = new Set();
        listeners.set(event, set);
      }
      set.add(listener);
      return provider;
    },
    removeListener(event: string, listener: Listener): typeof provider {
      listeners.get(event)?.delete(listener);
      return provider;
    },
    once(event: string, listener: Listener): typeof provider {
      const wrapper: Listener = (...args: any[]) => {
        provider.removeListener(event, wrapper);
        listener(...args);
      };
      return provider.on(event, wrapper);
    },
    request(args: { method: string; params?: unknown }): Promise<any> {
      if (!args || typeof args !== 'object' || typeof args.method !== 'string') {
        return Promise.reject(new ProviderRpcError(-32600, 'Expected a request object with a string method'));
      }
      const id = `qms-${nextId++}-${randomId()}`;
      return new Promise((resolve, reject) => {
        pendingCalls.set(id, { resolve, reject });
        window.postMessage({ channel: PAGE_CHANNEL, direction: 'request', id, method: args.method, params: args.params }, '*');
      });
    },
  };

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window) return;
    const data = event.data as any;
    if (!data || data.channel !== PAGE_CHANNEL) return;
    if (data.direction === 'response') {
      const pending = pendingCalls.get(data.id);
      if (!pending) return;
      pendingCalls.delete(data.id);
      if (data.error) pending.reject(new ProviderRpcError(Number(data.error.code ?? -32603), String(data.error.message ?? 'Provider error'), data.error.data));
      else pending.resolve(data.result);
    } else if (data.direction === 'event') {
      if (data.event === 'chainChanged' && typeof data.data === 'string') chainId = data.data;
      if (data.event === 'accountsChanged' && Array.isArray(data.data)) selectedAddress = typeof data.data[0] === 'string' ? data.data[0] : null;
      emit(String(data.event), data.data);
    }
  });

  // Initial state is fetched through the public whitelist; no account access is granted here.
  void provider.request({ method: 'eth_chainId' }).then((value: unknown) => { chainId = String(value); }).catch(() => undefined);
  void provider.request({ method: 'eth_accounts' }).then((value: unknown) => {
    if (Array.isArray(value) && typeof value[0] === 'string') selectedAddress = value[0];
  }).catch(() => undefined);

  const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0b1220"/><circle cx="32" cy="32" r="18" fill="none" stroke="#7c5cff" stroke-width="7"/><path d="M39 42l10 10" stroke="#7c5cff" stroke-width="7" stroke-linecap="round"/></svg>`;
  const info = Object.freeze({
    uuid: randomId(),
    name: 'QMS Wallet',
    icon: `data:image/svg+xml;base64,${btoa(iconSvg)}`,
    rdns: 'io.qms.wallet',
  });
  const detail = Object.freeze({ info, provider });

  function announce(): void {
    window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
  }
  window.addEventListener('eip6963:requestProvider', announce as EventListener);

  Object.defineProperty(window, 'qmsWallet', { value: provider, configurable: true, enumerable: false, writable: false });
  if (typeof (window as any).ethereum === 'undefined') {
    Object.defineProperty(window, 'ethereum', { value: provider, configurable: true, enumerable: true, writable: true });
  }
  announce();
})();
