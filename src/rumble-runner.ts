import type { RumbleState } from './store.js';
import { rumbleStore, feedbackStore } from './store.js';
import { buildNarrativePrompt, parseNarrativeEvents } from './narrative/generator.js';
import { RumbleDiscordBot } from './discord/bot.js';
import {
  EmbedBuilder,
} from 'discord.js';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import type { Client } from '@hiero-ledger/sdk';
import { TopicMessageSubmitTransaction } from '@hiero-ledger/sdk';
import type { HcsAuditEntry } from './types/index.js';

const ROUND_DELAY_MS = 8_000; // 8 seconds between rounds
const EVENT_EMOJIS = ['⚔️', '🌊', '💣', '🦑', '🔥', '⚡', '🏴‍☠️', '🗡️', '🪝', '🧨'];

function pickEmoji(): string {
  return EVENT_EMOJIS[Math.floor(Math.random() * EVENT_EMOJIS.length)];
}

/**
 * Schedules a rumble to auto-start at its startsAt time.
 * Once triggered, runs all rounds with delays until winners remain.
 */
export function scheduleRumble(
  rumbleId: string,
  bot: RumbleDiscordBot,
  llm: BaseChatModel,
  hederaClient: Client,
) {
  const rumble = rumbleStore.get(rumbleId);
  if (!rumble) return;

  const delay = Math.max(0, rumble.config.startsAt - Date.now());
  console.log(`[Runner] Rumble ${rumbleId} scheduled to start in ${Math.round(delay / 1000)}s`);

  if (delay <= 0) {
    console.log(`[Runner] Rumble ${rumbleId} start time already passed, starting NOW`);
    runFullRumble(rumbleId, bot, llm, hederaClient).catch(err => {
      console.error(`[Runner] Rumble ${rumbleId} failed:`, err);
    });
  } else {
    setTimeout(() => {
      console.log(`[Runner] Rumble ${rumbleId} timer fired, starting now`);
      runFullRumble(rumbleId, bot, llm, hederaClient).catch(err => {
        console.error(`[Runner] Rumble ${rumbleId} failed:`, err);
      });
    }, delay);
  }
}

async function runFullRumble(
  rumbleId: string,
  bot: RumbleDiscordBot,
  llm: BaseChatModel,
  hederaClient: Client,
) {
  const rumble = rumbleStore.get(rumbleId);
  if (!rumble) return;

  const channelId = rumble.config.channelId;
  if (!channelId) return;

  // Check minimum participants
  if (rumble.entrants.length < 2) {
    await bot.postEvents(channelId, ['Not enough participants to start. Rumble cancelled.'], 0);
    rumble.config.status = 'cancelled';
    return;
  }

  rumble.config.status = 'running';
  console.log(`[Runner] Starting rumble ${rumbleId} with ${rumble.entrants.length} participants`);

  // Post session start embed
  await postSessionStart(bot, channelId, rumble);
  await sleep(3000);

  let round = 1;
  const totalParticipants = rumble.entrants.length;
  const estimatedRounds = Math.ceil(Math.log2(totalParticipants / rumble.config.winnerCount)) + 1;

  while (true) {
    const survivors = rumble.entrants.filter(e => !e.eliminated);

    if (survivors.length <= rumble.config.winnerCount) {
      break;
    }

    // How many to eliminate this round
    const remaining = survivors.length - rumble.config.winnerCount;
    let eliminateCount: number;
    if (remaining <= 2) {
      eliminateCount = remaining;
    } else if (survivors.length > 10) {
      eliminateCount = Math.min(Math.ceil(survivors.length * 0.3), remaining);
    } else {
      eliminateCount = Math.min(2, remaining);
    }

    // Generate narrative via LLM
    const feedback = feedbackStore.get(rumble.config.guildId);
    // Pacing: per-server feedback multiplier overrides the rumble's, then the 2.3 default.
    // Scales how many flavor events accompany the eliminations (higher = longer rounds).
    const multiplier = feedback?.eventMultiplier ?? rumble.config.eventMultiplier ?? 2.3;
    const eventCount = Math.min(12, Math.max(eliminateCount + 1, Math.round(eliminateCount * multiplier)));
    const narrativePrompt = buildNarrativePrompt({
      theme: rumble.config.theme,
      lore: rumble.config.lore,
      survivors,
      eliminateCount,
      eventCount,
      round,
      totalRounds: estimatedRounds,
      feedback,
    });

    let narrativeText: string;
    try {
      console.log(`[Runner] Generating narrative for round ${round} (${survivors.length} survivors, eliminating ${eliminateCount})`);
      const aiMessage = await llm.invoke(narrativePrompt);
      narrativeText = typeof aiMessage.content === 'string'
        ? aiMessage.content
        : JSON.stringify(aiMessage.content);
      console.log(`[Runner] Narrative generated: ${narrativeText.slice(0, 100)}...`);
    } catch (err) {
      console.error(`[Runner] Narrative generation failed round ${round}:`, err);
      // Fallback: simple eliminations
      const toElim = survivors.slice(0, eliminateCount);
      narrativeText = toElim.map(e =>
        `[ELIMINATED: ${e.discordUsername}] ${e.discordUsername} was swallowed by the sea!`
      ).join('\n');
    }

    // Parse and apply eliminations
    const { events, eliminated } = parseNarrativeEvents(narrativeText, round, survivors);

    for (const userId of eliminated) {
      const entrant = rumble.entrants.find(e => e.discordUserId === userId);
      if (entrant && !entrant.eliminated) {
        entrant.eliminated = true;
        entrant.eliminatedAt = Date.now();
        entrant.placement = survivors.length - eliminated.indexOf(userId);
      }
    }

    const remainingSurvivors = rumble.entrants.filter(e => !e.eliminated);

    // Post round embed in Rumble Royale format
    await postRoundEmbed(bot, channelId, rumble, round, events, eliminated.length, remainingSurvivors.length);

    // Log to HCS
    await logToHcs(rumble, rumbleId, round, eliminated, remainingSurvivors.length, hederaClient);

    round++;

    // Check if done
    if (remainingSurvivors.length <= rumble.config.winnerCount) {
      break;
    }

    // Delay between rounds
    await sleep(ROUND_DELAY_MS);
  }

  // Mark complete + set winners
  rumble.config.status = 'completed';
  const finalSurvivors = rumble.entrants.filter(e => !e.eliminated);
  rumble.winners = finalSurvivors.map(e => ({
    discordUserId: e.discordUserId,
    discordUsername: e.discordUsername,
    prizeHbar: rumble.config.prizeHbar / rumble.config.winnerCount,
    claimed: false,
  }));

  await sleep(3000);
  await bot.postWinners(channelId, rumbleId, rumble.winners.map(w => ({
    username: w.discordUsername,
    prizeHbar: w.prizeHbar,
  })));

  // Log winners to HCS
  await logToHcs(rumble, rumbleId, round, [], 0, hederaClient, true);

  console.log(`[Runner] Rumble ${rumbleId} complete! Winners: ${finalSurvivors.map(e => e.discordUsername).join(', ')}`);
}

async function postSessionStart(bot: RumbleDiscordBot, channelId: string, rumble: RumbleState) {
  const embed = new EmbedBuilder()
    .setTitle('⚔️ Battle Royale has begun!')
    .setDescription([
      `**Number of participants:** ${rumble.entrants.length}`,
      `**Theme:** ${rumble.config.theme}`,
      `**Prize:** ${rumble.config.prizeHbar} HBAR 💰`,
      `**Winners:** ${rumble.config.winnerCount} survivors`,
      '',
      rumble.config.lore ? `*${rumble.config.lore.slice(0, 300)}*` : '',
    ].filter(Boolean).join('\n'))
    .setColor(0xf59e0b)
    .setFooter({ text: `Rumble ${rumble.config.id} • HCS: ${rumble.config.hcsTopicId}` })
    .setTimestamp();

  await bot.sendEmbed(channelId, embed);
}

async function postRoundEmbed(
  bot: RumbleDiscordBot,
  channelId: string,
  rumble: RumbleState,
  round: number,
  events: Array<{ text: string; eliminated?: string[] }>,
  eliminatedCount: number,
  survivorsLeft: number,
) {
  // Format events as short bullet points with emojis
  const lines = events.map(e => {
    if (e.eliminated && e.eliminated.length > 0) {
      return `💀 | ${e.text.replace(/^💀\s*/, '')}`;
    }
    return `${pickEmoji()} | ${e.text}`;
  });

  const embed = new EmbedBuilder()
    .setTitle(`Round ${round}`)
    .setDescription([
      ...lines,
      '',
      `**Players Left:** ${survivorsLeft}`,
    ].join('\n'))
    .setColor(survivorsLeft <= rumble.config.winnerCount + 2 ? 0xff4444 : 0x6366f1)
    .setFooter({ text: `Theme: ${rumble.config.theme}` });

  await bot.sendEmbed(channelId, embed);
}

async function logToHcs(
  rumble: RumbleState,
  rumbleId: string,
  round: number,
  eliminated: string[],
  survivorsRemaining: number,
  client: Client,
  isComplete = false,
) {
  if (!rumble.config.hcsTopicId) return;

  const auditEntry: HcsAuditEntry = {
    type: isComplete ? 'winners' : 'round_event',
    rumbleId,
    data: {
      round,
      eliminatedNames: eliminated.map(id =>
        rumble.entrants.find(e => e.discordUserId === id)?.discordUsername
      ),
      survivorsRemaining,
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
    // Fire and forget — don't block rounds on HCS
    await msgTx.execute(client);
  } catch (err) {
    console.error(`[Runner] HCS log failed round ${round}:`, err);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
