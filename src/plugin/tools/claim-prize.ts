import { z } from 'zod';
import {
  BaseTool,
  Context,
  handleTransaction,
  transactionToolOutputParser,
} from '@hashgraph/hedera-agent-kit';
import {
  Client,
  TransferTransaction,
  Hbar,
  AccountId,
  TopicMessageSubmitTransaction,
} from '@hiero-ledger/sdk';
import type { HcsAuditEntry } from '../../types/index.js';
import { rumbleStore, walletLinks } from '../../store.js';
import { getDistributor } from '../../config.js';

export class ClaimPrizeTool extends BaseTool {
  method = 'claim_prize';
  name = 'Claim Rumble Prize';
  description = `
Transfers HBAR prize to a rumble winner who provides their wallet.

Parameters:
- rumbleId (string, required): The completed rumble
- discordUserId (string, required): Discord user claiming
- wallet (string, required): Hedera account to receive prize (e.g. "0.0.1234567")

Validates the user is a winner, hasn't already claimed, then transfers HBAR.
Also saves the wallet link for future rumbles.
`;

  parameters = z.object({
    rumbleId: z.string(),
    discordUserId: z.string(),
    wallet: z.string().regex(/^0\.0\.\d+$/, 'Must be a valid Hedera account ID'),
  });

  outputParser = transactionToolOutputParser;

  constructor(private context: Context) {
    super();
  }

  async normalizeParams(params: z.infer<typeof this.parameters>, _context: Context, _client: Client) {
    return params;
  }

  async coreAction(
    params: z.infer<typeof this.parameters>,
    context: Context,
    client: Client,
  ) {
    const rumble = rumbleStore.get(params.rumbleId);
    if (!rumble) return { success: false, reason: 'Rumble not found' };

    if (rumble.config.status !== 'completed') {
      return { success: false, reason: 'Rumble is not completed yet' };
    }

    const winner = rumble.winners.find(w => w.discordUserId === params.discordUserId);
    if (!winner) {
      return { success: false, reason: 'You are not a winner of this rumble' };
    }

    if (winner.claimed) {
      return { success: false, reason: 'Prize already claimed' };
    }

    // Transfer HBAR to winner from the distributor account (defaults to operator)
    const distributor = getDistributor(client);
    const transferTx = new TransferTransaction()
      .addHbarTransfer(AccountId.fromString(distributor.accountId), new Hbar(-winner.prizeHbar))
      .addHbarTransfer(AccountId.fromString(params.wallet), new Hbar(winner.prizeHbar))
      .setTransactionMemo(`Rumble ${params.rumbleId} prize — ${winner.discordUsername}`);

    const result = await handleTransaction(transferTx, distributor.client, context);
    const txId = ('raw' in result) ? result.raw.transactionId : undefined;

    // Mark claimed
    winner.claimed = true;
    winner.claimedAt = Date.now();
    winner.wallet = params.wallet;
    winner.txId = txId;

    // Save wallet link for future
    walletLinks.set(params.discordUserId, params.wallet);

    // Log to HCS
    if (rumble.config.hcsTopicId) {
      const auditEntry: HcsAuditEntry = {
        type: 'payout',
        rumbleId: params.rumbleId,
        data: {
          winner: winner.discordUsername,
          wallet: params.wallet,
          amountHbar: winner.prizeHbar,
          txId,
        },
        timestamp: Date.now(),
      };

      try {
        const msgTx = new TopicMessageSubmitTransaction()
          .setTopicId(rumble.config.hcsTopicId)
          .setMessage(JSON.stringify(auditEntry));
        await handleTransaction(msgTx, client, context);
      } catch (err) {
        console.error('[ClaimPrize] HCS logging failed:', err);
      }
    }

    return {
      success: true,
      txId,
      amountHbar: winner.prizeHbar,
      message: `Prize claimed! ${winner.prizeHbar} HBAR sent to ${params.wallet}. TX: ${txId}`,
    };
  }

  async shouldSecondaryAction() {
    return false;
  }

  async secondaryAction() {
    return null;
  }
}
