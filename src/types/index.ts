export interface RumbleConfig {
  id: string;
  guildId: string;
  channelId: string;
  prizeHbar: number;
  winnerCount: number;
  maxParticipants: number;
  theme: string;
  lore?: string;
  durationMs: number;
  escrowTxId?: string;
  escrowMemo?: string;
  adminWallet?: string;
  hcsTopicId?: string;
  messageId?: string; // Discord message with the entry button
  status: 'awaiting_funding' | 'open' | 'running' | 'completed' | 'cancelled';
  createdAt: number;
  startsAt: number;
  eventMultiplier: number; // messages ≈ participants × multiplier
}

export interface Entrant {
  discordUserId: string;
  discordUsername: string;
  eliminated: boolean;
  eliminatedAt?: number;
  eliminationEvent?: string;
  placement?: number;
}

export interface Winner {
  discordUserId: string;
  discordUsername: string;
  prizeHbar: number;
  wallet?: string;
  claimed: boolean;
  claimedAt?: number;
  txId?: string;
}

export interface RumbleEvent {
  round: number;
  text: string;
  eliminated?: string[]; // discord user IDs eliminated this event
  timestamp: number;
}

export interface NarrativeFeedback {
  guildId: string;
  doMore: string[];
  doLess: string[];
  eventMultiplier: number;
  updatedAt: number;
}

export interface HcsAuditEntry {
  type: 'rumble_created' | 'funding_confirmed' | 'round_event' | 'winners' | 'payout';
  rumbleId: string;
  data: Record<string, unknown>;
  timestamp: number;
}
