import type { Entrant, RumbleEvent, NarrativeFeedback } from '../types/index.js';

/**
 * Builds the LLM prompt for narrative generation.
 * The agent uses this context to generate themed elimination text,
 * then passes it to the run_rumble tool.
 */
export function buildNarrativePrompt(opts: {
  theme: string;
  lore?: string;
  survivors: Entrant[];
  eliminateCount: number;
  eventCount?: number;
  round: number;
  totalRounds: number;
  feedback?: NarrativeFeedback;
}): string {
  const names = opts.survivors.map(e => e.discordUsername);
  const feedbackBlock = opts.feedback
    ? `\nCommunity feedback:
- DO MORE: ${opts.feedback.doMore.join(', ') || 'none yet'}
- DO LESS: ${opts.feedback.doLess.join(', ') || 'none yet'}
Apply this feedback to your narrative style.\n`
    : '';

  const loreBlock = opts.lore
    ? `\nPROJECT LORE:\n${opts.lore}\nUse characters, locations, and tone from this lore in your events.\n`
    : '';

  return `You are narrating a battle royale rumble in a Discord server.

THEME: ${opts.theme}
${loreBlock}
ROUND ${opts.round} of ~${opts.totalRounds}
SURVIVORS (${names.length}): ${names.join(', ')}
ELIMINATE THIS ROUND: exactly ${opts.eliminateCount}
${feedbackBlock}
Generate ${opts.eventCount ?? 3 + opts.eliminateCount} events. Rules:
- ONE SHORT sentence per event (max 15 words). Punchy, no fluff.
- Match the theme/lore
- Mix: combat eliminations, self-defeating comedy, near-misses, environmental chaos, revivals
- Self-defeats and comedy > generic fights
- Use Discord usernames in bold: **username**
- Exactly ${opts.eliminateCount} elimination(s) marked as [ELIMINATED: username]
- Non-eliminations must NOT have [ELIMINATED:] prefix
- Later rounds = more dramatic tension
- PG-13, lighthearted, no gore

One event per line. Keep them SHORT like these examples:
**SailorSteve** found a rusty compass and bonked himself in the forehead.
[ELIMINATED: PirateJoe] **PirateJoe** tripped over a treasure chest and rolled off the deck!
**CaptainNemo** dodged a falling barrel by pure luck.
[ELIMINATED: SharkBait] **SharkBait** tried to divide by zero and reality flipped inside out.`;
}

/**
 * Parses LLM narrative output into structured events.
 */
export function parseNarrativeEvents(
  llmOutput: string,
  round: number,
  survivors: Entrant[],
): { events: RumbleEvent[]; eliminated: string[] } {
  const lines = llmOutput.trim().split('\n').filter(l => l.trim().length > 0);
  const events: RumbleEvent[] = [];
  const eliminated: string[] = [];

  const nameToId = new Map(
    survivors.map(e => [e.discordUsername.toLowerCase(), e.discordUserId])
  );

  for (const line of lines) {
    const elimMatch = line.match(/^\[ELIMINATED:\s*(.+?)\]\s*(.+)$/);

    if (elimMatch) {
      const username = elimMatch[1].trim();
      const text = elimMatch[2].trim();
      const userId = nameToId.get(username.toLowerCase());
      if (userId && !eliminated.includes(userId)) {
        eliminated.push(userId);
      }
      events.push({
        round,
        text: `💀 ${text}`,
        eliminated: userId ? [userId] : [],
        timestamp: Date.now(),
      });
    } else {
      events.push({
        round,
        text: line.trim(),
        timestamp: Date.now(),
      });
    }
  }

  return { events, eliminated };
}
