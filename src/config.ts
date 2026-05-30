import { Client, PrivateKey } from '@hiero-ledger/sdk';

/**
 * Central network + account configuration.
 *
 * Network is chosen via HEDERA_NETWORK ("mainnet" | "testnet", default testnet).
 * The prize-paying account ("distributor") defaults to the operator account, but
 * can be split off to a dedicated wallet via DISTRIBUTOR_ACCOUNT_ID +
 * DISTRIBUTOR_PRIVATE_KEY — keeps the prize treasury key separate from the hot
 * operator key the autonomous agent signs with. That key lives only in .env
 * (gitignored), never in the repo.
 */

export type HederaNetwork = 'testnet' | 'mainnet';

export const NETWORK: HederaNetwork =
  process.env.HEDERA_NETWORK?.toLowerCase() === 'mainnet' ? 'mainnet' : 'testnet';

/** Public mirror-node REST base. Overridable via MIRROR_NODE_URL. */
export const MIRROR_NODE_BASE =
  process.env.MIRROR_NODE_URL?.replace(/\/$/, '') ??
  (NETWORK === 'mainnet'
    ? 'https://mainnet-public.mirrornode.hedera.com'
    : 'https://testnet.mirrornode.hedera.com');

/** Build a Client for the configured network (no operator set). */
export function makeClient(): Client {
  return NETWORK === 'mainnet' ? Client.forMainnet() : Client.forTestnet();
}

/**
 * The account that holds the prize pool and pays winners.
 * Returns a dedicated distributor client when DISTRIBUTOR_* env is set,
 * otherwise falls back to the operator client (the original, tested path).
 */
export function getDistributor(operatorClient: Client): { client: Client; accountId: string } {
  const id = process.env.DISTRIBUTOR_ACCOUNT_ID;
  const key = process.env.DISTRIBUTOR_PRIVATE_KEY;
  if (id && key) {
    const client = makeClient().setOperator(id, PrivateKey.fromStringECDSA(key));
    return { client, accountId: id };
  }
  return { client: operatorClient, accountId: operatorClient.operatorAccountId!.toString() };
}
