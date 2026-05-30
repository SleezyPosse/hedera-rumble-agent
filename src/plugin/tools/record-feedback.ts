import { z } from 'zod';
import { BaseTool, Context } from '@hashgraph/hedera-agent-kit';
import { Client } from '@hiero-ledger/sdk';
import { feedbackStore } from '../../store.js';

export class RecordFeedbackTool extends BaseTool {
  method = 'record_feedback';
  name = 'Record Rumble Feedback';
  description = `
Records community/admin feedback to shape future rumble narratives.

Parameters:
- guildId (string, required): Discord server ID
- doMore (string[], optional): Things to do more of (e.g. "self-defeating moments", "sea creatures", "reference The Barnacle King")
- doLess (string[], optional): Things to reduce (e.g. "generic sword fights", "long descriptions")
- eventMultiplier (number, optional): Adjust narrative length. Default 2.3 means ~2.3 events per participant. Higher = longer rumble.

Feedback persists across rumbles for the same server and is fed into
the narrative prompt for all future rumbles.
`;

  parameters = z.object({
    guildId: z.string(),
    doMore: z.array(z.string()).optional().default([]),
    doLess: z.array(z.string()).optional().default([]),
    eventMultiplier: z.number().positive().optional(),
  });

  outputParser = undefined;

  async normalizeParams(params: z.infer<typeof this.parameters>, _context: Context, _client: Client) {
    return params;
  }

  async coreAction(
    params: z.infer<typeof this.parameters>,
    _context: Context,
    _client: Client,
  ) {
    const existing = feedbackStore.get(params.guildId);

    const updated = {
      guildId: params.guildId,
      doMore: [...new Set([...(existing?.doMore ?? []), ...params.doMore])],
      doLess: [...new Set([...(existing?.doLess ?? []), ...params.doLess])],
      eventMultiplier: params.eventMultiplier ?? existing?.eventMultiplier ?? 2.3,
      updatedAt: Date.now(),
    };

    feedbackStore.set(params.guildId, updated);

    return {
      success: true,
      feedback: updated,
      message: `Feedback saved! Do more: ${updated.doMore.join(', ') || 'none'}. Do less: ${updated.doLess.join(', ') || 'none'}. Event multiplier: ${updated.eventMultiplier}x.`,
    };
  }

  async shouldSecondaryAction() {
    return false;
  }

  async secondaryAction() {
    return null;
  }
}
