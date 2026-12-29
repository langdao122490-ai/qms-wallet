import { PROVIDER_ERRORS } from './errors';

export interface EthAccountsPermission {
  id: string;
  parentCapability: 'eth_accounts';
  invoker: string;
  date: number;
  caveats: Array<{ type: 'restrictReturnedAccounts'; value: string[] }>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Validate an EIP-2255 wallet_requestPermissions request. This wallet supports only the
 * eth_accounts capability without caveats, which is the shape used by injected connectors.
 */
export function parseWalletRequestPermissions(params: unknown): { parentCapability: 'eth_accounts' } {
  if (!Array.isArray(params) || params.length !== 1 || !isRecord(params[0])) {
    throw PROVIDER_ERRORS.invalidParams('wallet_requestPermissions expects one permission request object');
  }
  const request = params[0];
  const entries = Object.entries(request);
  if (entries.length === 0) {
    throw PROVIDER_ERRORS.invalidParams('At least one permission must be requested');
  }
  for (const [capability] of entries) {
    if (capability !== 'eth_accounts') {
      throw PROVIDER_ERRORS.unsupported(`Unsupported permission: ${capability}`);
    }
  }
  const caveats = request.eth_accounts;
  if (!isRecord(caveats)) {
    throw PROVIDER_ERRORS.invalidParams('eth_accounts permission caveats must be an object');
  }
  if (Object.keys(caveats).length > 0) {
    throw PROVIDER_ERRORS.unsupported('Unsupported eth_accounts permission caveats');
  }
  return { parentCapability: 'eth_accounts' };
}

/** Build the EIP-2255 permission object returned for an authorized site. */
export function buildEthAccountsPermission(params: {
  origin: string;
  address: string;
  id: string;
  date?: number;
}): EthAccountsPermission {
  return {
    id: params.id,
    parentCapability: 'eth_accounts',
    invoker: params.origin,
    date: params.date ?? Date.now(),
    caveats: [{ type: 'restrictReturnedAccounts', value: [params.address] }],
  };
}
