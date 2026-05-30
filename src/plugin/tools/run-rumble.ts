import { z } from 'zod';
import {
  BaseTool,
  Context,
  handleTransaction,
} from '@hashgraph/hedera-agent-kit';
import { Client, TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import type { RumbleEvent, HcsAuditEntry } from '../../types/index.js';
import { parseNarrativeEvents } from '../../narrative/generator.js';
import { rumbleStore } from '../../store.js';

export class RunRumbleTool extends BaseTool {
  method = 'run_rumble';
  name = 'Run Rumble Round';
  description = `
Executes one round of the battle royale — processes narrative events
and eliminates participants. Call repeatedly until complete.

Parameters:
- rumbleId (string, required): The rumble to advance
- narrativeText (string, required): LLM-generated narrative events for this round.
  Generate themed text with [ELIMINATED: username] markers for eliminations.

Each round eliminates 1-3 participants. Events are logged to HCS.
Returns remaining survivors and whether the rumble is complete.
`;

  parameters = z.object({
    rumbleId: z.string(),
    narrativeText: z.string().min(10),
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
    if (!rumble) return { success: false, reason: 'Rumble not found' };

    if (rumble.config.status === 'completed') {
      return { success: false, reason: 'Rumble already completed' };
    }

    if (rumble.config.status === 'open') {
      rumble.config.status = 'running';
    }

    const survivors = rumble.entrants.filter(e => !e.eliminated);
    const eliminatedCount = rumble.entrants.filter(e => e.eliminated).length;
    const currentRound = Math.floor(eliminatedCount / 2) + 1;

    // Parse narrative
    const { events, eliminated } = parseNarrativeEvents(
      params.narrativeText,
      currentRound,
      survivors,
    );

    // Mark eliminated
    for (const userId of eliminated) {
      const entrant = rumble.entrants.find(e => e.discordUserId === userId);
      if (entrant && !entrant.eliminated) {
        entrant.eliminated = true;
        entrant.eliminatedAt = Date.now();
      }
    }

    const remainingSurvivors = rumble.entrants.filter(e => !e.eliminated);
    const isComplete = remainingSurvivors.length <= rumble.config.winnerCount;

    if (isComplete) {
      rumble.config.status = 'completed';
      rumble.winners = remainingSurvivors.map(e => ({
        discordUserId: e.discordUserId,
        discordUsername: e.discordUsername,
        prizeHbar: rumble.config.prizeHbar / rumble.config.winnerCount,
        claimed: false,
      }));
    }

    // Log to HCS
    if (rumble.config.hcsTopicId) {
      const auditEntry: HcsAuditEntry = {
        type: isComplete ? 'winners' : 'round_event',
        rumbleId: params.rumbleId,
        data: {
          round: currentRound,
          eliminatedNames: eliminated.map(id =>
            rumble.entrants.find(e => e.discordUserId === id)?.discordUsername
          ),
          survivorsRemaining: remainingSurvivors.length,
          ...(isComplete && {
            winners: rumble.winners.map(w => w.discordUsername),
          }),
        },
        timestamp: Date.now(),
      };

      try {
        const msgTx = new TopicMessageSubmitTransaction()
          .setTopicId(rumble.config.hcsTopicId)
          .setMessage(JSON.stringify(auditEntry));
        await handleTransaction(msgTx, client, context);
      } catch (err) {
        console.error('[RunRumble] HCS logging failed:', err);
      }
    }

    return {
      success: true,
      round: currentRound,
      events: events.map(e => e.text),
      eliminated: eliminated.length,
      survivorsRemaining: remainingSurvivors.map(e => e.discordUsername),
      isComplete,
      winners: isComplete
        ? rumble.winners.map(w => ({ username: w.discordUsername, prizeHbar: w.prizeHbar }))
        : undefined,
    };
  }

  async shouldSecondaryAction() {
    return false;
  }

  async secondaryAction() {
    return null;
  }
}
