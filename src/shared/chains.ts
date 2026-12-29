import chainsJson from './chains.json';
import type { ChainConfig, ChainPublicInfo } from './types';

function assertChain(c: ChainConfig): void {
  if (!Number.isSafeInteger(c.chainId) || c.chainId <= 0) throw new Error(`Invalid chainId for ${c.name}`);
  if (!Array.isArray(c.rpc) || c.rpc.length === 0) throw new Error(`No RPC configured for ${c.name}`);
  if (c.nativeCurrency.decimals !== 18) throw new Error(`Only 18-decimal native currencies are supported in M1: ${c.name}`);
  if (!c.qmsWallet?.profile) throw new Error(`Missing qmsWallet.profile for ${c.name}`);
  if (!c.qmsWallet.historyApi) throw new Error(`Missing historyApi for ${c.name}`);
  for (const url of [c.rpc[0], c.qmsWallet.historyApi]) {
    const parsed = new URL(url as string);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error(`Unsupported URL scheme: ${url}`);
  }
}

export const CHAINS: readonly ChainConfig[] = (chainsJson as ChainConfig[]).map((c) => {
  assertChain(c);
  return c;
});

export function getChain(chainId: number): ChainConfig {
  const chain = CHAINS.find((c) => c.chainId === chainId);
  if (!chain) throw new Error(`Unsupported chain: ${chainId}`);
  return chain;
}

export function originPatternForUrl(url: string): string {
  const u = new URL(url);
  return `${u.protocol}//${u.host}/*`;
}

/** Host permissions are derived only from configured RPC and history API origins. */
export function getHostPermissions(chains: readonly ChainConfig[] = CHAINS): string[] {
  const origins = new Set<string>();
  for (const chain of chains) {
    for (const rpc of chain.rpc) origins.add(originPatternForUrl(rpc));
    origins.add(originPatternForUrl(chain.qmsWallet.historyApi));
  }
  return [...origins].sort();
}

export function toPublicChain(chain: ChainConfig): ChainPublicInfo {
  return {
    chainId: chain.chainId,
    name: chain.name,
    shortName: chain.shortName,
    symbol: chain.nativeCurrency.symbol,
    decimals: chain.nativeCurrency.decimals,
    explorerUrl: chain.explorers[0]?.url ?? '',
    faucetUrl: chain.faucets[0] ?? null,
    profile: chain.qmsWallet.profile,
    testnet: chain.qmsWallet.testnet,
    supportsWithdrawals: chain.qmsWallet.supportsWithdrawals,
    largeTransferThreshold: chain.qmsWallet.largeTransferThreshold,
    gasBufferBps: chain.qmsWallet.gasBufferBps,
    rpcHost: new URL(chain.rpc[0] as string).host,
  };
}

