import { z } from 'zod';
import {
  BaseTool,
  Context,
  handleTransaction,
} from '@hashgraph/hedera-agent-kit';
import {
  Client,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
} from '@hiero-ledger/sdk';
import { randomBytes } from 'crypto';
import type { RumbleConfig, HcsAuditEntry } from '../../types/index.js';
import { rumbleStore } from '../../store.js';
import { getDistributor } from '../../config.js';

export class CreateRumbleTool extends BaseTool {
  method = 'create_rumble';
  name = 'Create Rumble Giveaway';
  description = `
Creates a new battle royale rumble giveaway.

Parameters:
- prizeHbar (number, required): Total HBAR prize pool
- winnerCount (number, required): Number of survivors who win
- maxParticipants (number, optional): Max entrants (default 50)
- theme (string, required): Narrative theme (e.g. "underwater pirate shipwreck")
- lore (string, optional): Project lore for richer narrative (characters, world, tone)
- startsInMinutes (number, required): Minutes until rumble starts (entry window)
- guildId (string, required): Discord server ID
- channelId (string, required): Channel to post in
- eventMultiplier (number, optional): Events per participant (default 2.3)

Flow:
1. Creates HCS topic for audit trail
2. Logs config to HCS
3. Returns rumble ID + funding instructions (admin sends HBAR with memo)
4. Once funded, entry opens via Discord button
`;

  parameters = z.object({
    prizeHbar: z.number().positive('Prize must be positive'),
    winnerCount: z.number().int().min(1).max(20),
    maxParticipants: z.number().int().min(2).max(200).optional().default(50),
    theme: z.string().min(3),
    lore: z.string().optional(),
    startsInMinutes: z.number().positive().max(10080), // max 1 week
    guildId: z.string(),
    channelId: z.string(),
    eventMultiplier: z.number().positive().optional().default(2.3),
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
    const rumbleId = randomBytes(4).toString('hex');
    const now = Date.now();
    const startsAt = now + params.startsInMinutes * 60 * 1000;
    const escrowMemo = `rumble-${rumbleId}`;

    // Create HCS topic for audit trail
    const topicTx = new TopicCreateTransaction()
      .setTopicMemo(`Rumble ${rumbleId} — ${params.theme}`)
      .setSubmitKey(client.operatorPublicKey!);

    const topicResult = await handleTransaction(topicTx, client, context);
    const hcsTopicId = ('raw' in topicResult && topicResult.raw.topicId)
      ? topicResult.raw.topicId.toString()
      : 'pending';

    const config: RumbleConfig = {
      id: rumbleId,
      guildId: params.guildId,
      channelId: params.channelId,
      prizeHbar: params.prizeHbar,
      winnerCount: params.winnerCount,
      maxParticipants: params.maxParticipants,
      theme: params.theme,
      lore: params.lore,
      durationMs: params.startsInMinutes * 60 * 1000,
      escrowMemo,
      hcsTopicId,
      status: 'awaiting_funding',
      createdAt: now,
      startsAt,
      eventMultiplier: params.eventMultiplier,
    };

    // Log to HCS
    if (hcsTopicId !== 'pending') {
      const auditEntry: HcsAuditEntry = {
        type: 'rumble_created',
        rumbleId,
        data: {
          prizeHbar: params.prizeHbar,
          winnerCount: params.winnerCount,
          maxParticipants: params.maxParticipants,
          theme: params.theme,
          startsAt,
        },
        timestamp: now,
      };

      const msgTx = new TopicMessageSubmitTransaction()
        .setTopicId(hcsTopicId)
        .setMessage(JSON.stringify(auditEntry));

      await handleTransaction(msgTx, client, context);
    }

    rumbleStore.set(rumbleId, { config, entrants: [], winners: [] });

    // Prize is funded to the distributor account (defaults to the operator)
    const fundingAccount = getDistributor(client).accountId;
    const startsAtUnix = Math.floor(startsAt / 1000);

    return {
      rumbleId,
      hcsTopicId,
      escrowMemo,
      status: 'awaiting_funding',
      message: [
        `Rumble "${params.theme}" created! ID: ${rumbleId}`,
        ``,
        `To fund it, send ${params.prizeHbar} HBAR to ${fundingAccount} with memo: ${escrowMemo}`,
        `Once I confirm the transfer, I'll post the entry button.`,
        ``,
        `Rumble starts: <t:${startsAtUnix}:F> (<t:${startsAtUnix}:R>)`,
        `Winners: ${params.winnerCount} | Max participants: ${params.maxParticipants}`,
        `HCS audit: ${hcsTopicId}`,
      ].join('\n'),
    };
  }

  async shouldSecondaryAction() {
    return false;
  }

  async secondaryAction() {
    return null;
  }
}
