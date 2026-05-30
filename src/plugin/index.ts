import { Plugin, Context } from '@hashgraph/hedera-agent-kit';
import { CreateRumbleTool } from './tools/create-rumble.js';
import { ConfirmFundingTool } from './tools/confirm-funding.js';
import { RunRumbleTool } from './tools/run-rumble.js';
import { ClaimPrizeTool } from './tools/claim-prize.js';
import { RecordFeedbackTool } from './tools/record-feedback.js';

export const rumblePlugin: Plugin = {
  name: 'hedera-rumble-plugin',
  version: '1.0.0',
  description:
    'AI-powered battle royale giveaway plugin for Discord communities. ' +
    'Themed narrative eliminations with on-chain HBAR escrow and HCS audit trail.',
  tools: (context: Context) => [
    new CreateRumbleTool(context),
    new ConfirmFundingTool(context),
    new RunRumbleTool(context),
    new ClaimPrizeTool(context),
    new RecordFeedbackTool(),
  ],
};

export default rumblePlugin;
