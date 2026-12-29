import { EVENT_CHANNEL, UI_CHANNEL, type UiRequest, type UiRequestMap, type UiRequestType, type UiResponse } from './protocol';

export class UiError extends Error {
  readonly code: string;
  readonly data?: unknown;
  constructor(code: string, message: string, data?: unknown) {
    super(message);
    this.name = 'UiError';
    this.code = code;
    this.data = data;
  }
}

export async function sendUi<T extends UiRequestType>(request: Extract<UiRequest, { type: T }>): Promise<UiRequestMap[T]> {
  let response: UiResponse<T> | undefined;
  try {
    response = (await chrome.runtime.sendMessage({ channel: UI_CHANNEL, request })) as UiResponse<T> | undefined;
  } catch (error) {
    throw new UiError('BACKGROUND_UNAVAILABLE', error instanceof Error ? error.message : 'Wallet background is unavailable');
  }
  if (!response) throw new UiError('BACKGROUND_UNAVAILABLE', 'Wallet background returned no response');
  if (!response.ok) throw new UiError(response.error.code, response.error.message, response.error.data);
  return response.result;
}

export function onUiEvent(handler: (event: { event: string; pendingId?: string }) => void): () => void {
  const listener = (message: unknown) => {
    const m = message as { channel?: unknown; event?: unknown; pendingId?: unknown } | null;
    if (!m || m.channel !== EVENT_CHANNEL || typeof m.event !== 'string') return;
    handler({ event: m.event, ...(typeof m.pendingId === 'string' ? { pendingId: m.pendingId } : {}) });
  };
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(area);
      return ok;
    } catch {
      return false;
    }
  }
}

export function errorToText(error: unknown, translate: (e: { code: string; message: string }) => string): string {
  if (error instanceof UiError) return translate({ code: error.code, message: error.message });
  if (error && typeof error === 'object' && 'code' in error && 'message' in error) {
    return translate({ code: String((error as { code: unknown }).code), message: String((error as { message: unknown }).message) });
  }
  return error instanceof Error ? error.message : translate({ code: 'DEFAULT', message: '' });
}
