import type { RumbleConfig, Entrant, Winner, NarrativeFeedback } from './types/index.js';

export interface RumbleState {
  config: RumbleConfig;
  entrants: Entrant[];
  winners: Winner[];
}

export const rumbleStore = new Map<string, RumbleState>();
export const feedbackStore = new Map<string, NarrativeFeedback>();

// discord_user_id → wallet (persistent across rumbles)
export const walletLinks = new Map<string, string>();
