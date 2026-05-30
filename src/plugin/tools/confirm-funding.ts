import { z } from 'zod';
import {
  BaseTool,
  Context,
  handleTransaction,
} from '@hashgraph/hedera-agent-kit';
import { Client, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import type { HcsAuditEntry } from '../../types/index.js';
import { rumbleStore } from '../../store.js';
import { getDistributor, MIRROR_NODE_BASE } from '../../config.js';

export class ConfirmFundingTool extends BaseTool {
  method = 'confirm_funding';
  name = 'Confirm Rumble Funding';
  description = `
Checks if the operator account has enough HBAR to fund the rumble prize.
Call this IMMEDIATELY after create_rumble — no admin action needed.

Parameters:
- rumbleId (string, required): The rumble to confirm funding for

Once confirmed:
- Updates rumble status to 'open'
- Logs funding confirmation to HCS
- The entry button and auto-start are triggered automatically
`;

  parameters = z.object({
    rumbleId: z.string(),
  });

  outputParser = undefined;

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
    if (!rumble) return { confirmed: false, reason: 'Rumble not found' };
    if (rumble.config.status !== 'awaiting_funding') {
      return { confirmed: false, reason: `Rumble is ${rumble.config.status}, not awaiting funding` };
    }

    // The prize is paid by the distributor account (defaults to the operator)
    const payerId = getDistributor(client).accountId;

    // Check distributor balance on mirror node
    const url = `${MIRROR_NODE_BASE}/api/v1/balances?account.id=${payerId}`;
    const res = await fetch(url);
    if (!res.ok) return { confirmed: false, reason: 'Mirror node query failed' };

    const data = await res.json() as {
      balances: Array<{ account: string; balance: number }>;
    };

    const balEntry = data.balances?.find(b => b.account === payerId);
    const balanceHbar = (balEntry?.balance ?? 0) / 1e8;

    if (balanceHbar < rumble.config.prizeHbar) {
      return {
        confirmed: false,
        reason: `Funding account balance is ${balanceHbar.toFixed(2)} HBAR but need ${rumble.config.prizeHbar}. Top up ${payerId} and try again.`,
      };
    }

    // Confirmed — distributor has enough
    rumble.config.status = 'open';

    // Log to HCS
    if (rumble.config.hcsTopicId) {
      const auditEntry: HcsAuditEntry = {
        type: 'funding_confirmed',
        rumbleId: params.rumbleId,
        data: {
          operatorBalance: balanceHbar,
          prizeHbar: rumble.config.prizeHbar,
        },
        timestamp: Date.now(),
      };

      try {
        const msgTx = new TopicMessageSubmitTransaction()
          .setTopicId(rumble.config.hcsTopicId)
          .setMessage(JSON.stringify(auditEntry));
        await handleTransaction(msgTx, client, context);
      } catch (err) {
        console.error('[ConfirmFunding] HCS logging failed:', err);
      }
    }

    return {
      confirmed: true,
      balanceHbar,
      message: `Operator has ${balanceHbar.toFixed(2)} HBAR — enough for the ${rumble.config.prizeHbar} HBAR prize. Rumble is now open for entries!`,
    };
  }

  async shouldSecondaryAction() {
    return false;
  }

  async secondaryAction() {
    return null;
  }
}
