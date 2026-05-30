import { PrivateKey } from '@hiero-ledger/sdk';
import { AgentMode } from '@hashgraph/hedera-agent-kit';
import { allCorePlugins } from '@hashgraph/hedera-agent-kit/plugins';
import { HederaLangchainToolkit } from '@hashgraph/hedera-agent-kit-langchain';
import { ChatBedrockConverse } from '@langchain/aws';
import { ChatPromptTemplate } from '@langchain/core/prompts';
import { AgentExecutor, createToolCallingAgent } from '@langchain/classic/agents';
import { BufferMemory } from '@langchain/classic/memory';
import * as dotenv from 'dotenv';
import { rumblePlugin } from './plugin/index.js';
import { NETWORK, makeClient } from './config.js';
import { RumbleDiscordBot } from './discord/bot.js';
import { scheduleRumble } from './rumble-runner.js';
import { rumbleStore } from './store.js';

dotenv.config();

const SYSTEM_PROMPT = `You are RumbleBot — an AI agent that runs battle royale giveaway games on the Hedera network.
You live inside a Discord server. Admins talk to you via Discord messages.

CRITICAL RULES:
- You MUST use your tools to perform actions. NEVER fake, simulate, or describe what a tool would do.
- To create a rumble: CALL the create_rumble tool. It returns the real memo and rumble ID.
- To check funding: CALL the confirm_funding tool. It checks the real mirror node.
- To run rounds: CALL the run_rumble tool. It processes real eliminations.
- To pay winners: CALL the claim_prize tool. It sends real HBAR.
- NEVER invent memo codes, rumble IDs, or transaction results. Only report what tools return.

When an admin wants to set up a rumble, gather these details (ask or accept all at once):
1. Prize amount (HBAR)
2. Number of winners
3. Theme and optional lore
4. When should it start? (e.g. "in 2 hours", "now")
5. Max participants (default 50)
6. Channel — use the channel ID from the message context when they say "this channel" or "here"

Once you have the details, IMMEDIATELY call create_rumble with:
- prizeHbar, winnerCount, theme, lore (if given)
- startsInMinutes: CALCULATE from currentTimeUTC in the context. Example: if currentTimeUTC is 2026-05-26T17:33:00Z and user says "17:40 UTC", that's 7 minutes. If they say "now" or "immediately", use 1. NEVER guess — do the math from the provided timestamp.
- guildId: extract from the message context
- channelId: extract from the message context
- maxParticipants (default 50)

After create_rumble succeeds, IMMEDIATELY call confirm_funding with the rumbleId.
confirm_funding checks if the operator has enough HBAR to cover the prize. If yes, the rumble opens automatically.
Do NOT ask the admin to send HBAR or mention memos. The operator funds prizes from its own balance.

For the rumble narrative: generate themed battle royale events. Mix self-defeating comedy,
environmental chaos, near-misses, and dramatic eliminations. Use participant Discord names.
Mark eliminations as [ELIMINATED: username] in your generated text.

Handle admin commands naturally:
- "send me that HBAR back" → cancel and refund
- "more sea creatures, less sword fights" → record feedback for future rumbles
- "make it longer next time" → adjust event multiplier

CRITICAL — ROUNDS ARE AUTOMATIC:
- You NEVER run rounds, generate narrative, or eliminate participants yourself.
- After funding is confirmed, the rumble auto-starts at the scheduled time. An automatic system handles all rounds, narrative generation, and posting results to Discord.
- If the admin says "start now" or "start in X minutes" AFTER funding, just acknowledge it. Do NOT generate battle text or call run_rumble.
- Your job ends after funding confirmation. The battle runs itself.
- If asked about status, check the rumble store — don't make up results.`;

async function main() {
  // Validate env
  const required = ['ACCOUNT_ID', 'PRIVATE_KEY', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'DISCORD_TOKEN', 'DISCORD_CLIENT_ID'];
  for (const key of required) {
    if (!process.env[key]) {
      console.error(`Missing ${key} in .env`);
      process.exit(1);
    }
  }

  // Distributor account is all-or-nothing: both vars, or neither (falls back to operator)
  const hasDistId = !!process.env.DISTRIBUTOR_ACCOUNT_ID;
  const hasDistKey = !!process.env.DISTRIBUTOR_PRIVATE_KEY;
  if (hasDistId !== hasDistKey) {
    console.error('Set BOTH DISTRIBUTOR_ACCOUNT_ID and DISTRIBUTOR_PRIVATE_KEY, or neither.');
    process.exit(1);
  }

  // Hedera client — network from HEDERA_NETWORK (default testnet)
  const client = makeClient().setOperator(
    process.env.ACCOUNT_ID!,
    PrivateKey.fromStringECDSA(process.env.PRIVATE_KEY!),
  );

  // Agent Kit toolkit with core plugins + rumble plugin
  const toolkit = new HederaLangchainToolkit({
    client,
    configuration: {
      plugins: [...allCorePlugins, rumblePlugin],
      context: { mode: AgentMode.AUTONOMOUS },
    },
  });

  // LLM via AWS Bedrock
  const llm = new ChatBedrockConverse({
    model: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
    region: process.env.AWS_BEDROCK_REGION ?? 'us-east-2',
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
    },
  });

  // Prompt template
  const prompt = ChatPromptTemplate.fromMessages([
    ['system', SYSTEM_PROMPT],
    ['placeholder', '{chat_history}'],
    ['human', '{input}'],
    ['placeholder', '{agent_scratchpad}'],
  ]);

  // Tools — cast to any to avoid langchain/core version mismatch
  const tools = toolkit.getTools() as any;

  // Agent
  const agent = createToolCallingAgent({ llm, tools, prompt });

  const memory = new BufferMemory({
    memoryKey: 'chat_history',
    inputKey: 'input',
    outputKey: 'output',
    returnMessages: true,
  });

  const executor = new AgentExecutor({
    agent,
    tools,
    memory,
    returnIntermediateSteps: false,
  });

  // Track which rumbles have been scheduled for auto-start
  const scheduledRumbles = new Set<string>();

  // Discord bot — only responds to admin mentions
  const adminIds = (process.env.DISCORD_ADMIN_IDS ?? '').split(',').filter(Boolean);
  const bot = new RumbleDiscordBot(
    process.env.DISCORD_TOKEN!,
    process.env.DISCORD_CLIENT_ID!,
    adminIds,
  );

  // Route Discord messages through the LLM agent
  bot.setMessageHandler(async (userId, username, channelId, content) => {
    // Inject channel + guild + time context so agent has IDs and current time
    const guildId = process.env.DISCORD_GUILD_ID ?? '';
    const nowUtc = new Date().toISOString();
    const input = `[Context: guildId=${guildId}, channelId=${channelId}, user=${username}, currentTimeUTC=${nowUtc}]\n${content}`;
    console.log(`[Agent] ${username}: ${content}`);

    // Clear memory for rumble creation requests to prevent agent from
    // hallucinating tool calls based on prior conversation history
    const isNewRumble = /rumble|create|start.*game|new.*battle/i.test(content);
    if (isNewRumble) {
      await memory.clear();
    }

    const response = await executor.invoke({ input });
    let output = response?.output ?? String(response);

    // Block the agent from hallucinating rumble rounds
    if (output.includes('[ELIMINATED:') || output.includes('ROUND 1') || output.includes('Survivors: ')) {
      output = 'The rumble will start automatically at the scheduled time. Rounds are handled by the auto-runner — sit tight!';
    }

    // Suppress agent reply entirely when the embed already covers it
    if (isNewRumble && output.includes('Rumble')) {
      console.log(`[Agent] Response suppressed (embed posted)`);

      // Still post announcements and schedule
      await bot.postPendingAnnouncements();
      for (const [id, rumble] of rumbleStore) {
        if (rumble.config.status === 'open' && !scheduledRumbles.has(id)) {
          scheduledRumbles.add(id);
          scheduleRumble(id, bot, llm, client);
        }
      }

      return ''; // empty string = no Discord reply
    }

    console.log(`[Agent] Response: ${output.slice(0, 200)}...`);

    // After every agent response, check if any rumble needs its entry button posted
    await bot.postPendingAnnouncements();

    // Schedule auto-start for any newly opened rumbles
    for (const [id, rumble] of rumbleStore) {
      if (rumble.config.status === 'open' && !scheduledRumbles.has(id)) {
        scheduledRumbles.add(id);
        scheduleRumble(id, bot, llm, client);
      }
    }

    return output;
  });

  // Wire claim handler through the agent's claim_prize tool
  bot.setClaimHandler(async (userId, username, rumbleId, wallet) => {
    const input = `User ${username} (Discord ID: ${userId}) is claiming prize for rumble ${rumbleId} with wallet ${wallet}`;
    const response = await executor.invoke({ input });
    return response?.output ?? String(response);
  });

  // Register commands + start
  if (process.env.DISCORD_GUILD_ID) {
    await bot.registerCommands(process.env.DISCORD_GUILD_ID);
  }
  await bot.start();

  console.log('\n🏴‍☠️ RumbleBot ready!');
  console.log(`   Tools: ${tools.length}`);
  console.log(`   Operator: ${process.env.ACCOUNT_ID}`);
  console.log(`   Network: ${NETWORK}`);
  console.log('   Listening on Discord — talk to the bot in your server\n');

  // Poll every 10s for rumbles that need announcements or scheduling
  setInterval(async () => {
    // Post entry buttons for any newly opened rumbles
    await bot.postPendingAnnouncements();

    for (const [id, rumble] of rumbleStore) {
      // Schedule rumbles that are open but not yet scheduled
      if (rumble.config.status === 'open' && !scheduledRumbles.has(id)) {
        scheduledRumbles.add(id);
        scheduleRumble(id, bot, llm, client);
      }
    }
  }, 10_000);

  // Keep process alive
  process.on('SIGINT', () => {
    console.log('\nShutting down...');
    bot.stop();
    client.close();
    process.exit(0);
  });
}

main().catch(console.error);
