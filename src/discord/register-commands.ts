import 'dotenv/config';
import { RumbleDiscordBot } from './bot.js';

const token = process.env.DISCORD_TOKEN;
const clientId = process.env.DISCORD_CLIENT_ID;
const guildId = process.env.DISCORD_GUILD_ID;

if (!token || !clientId || !guildId) {
  console.error('Missing DISCORD_TOKEN, DISCORD_CLIENT_ID, or DISCORD_GUILD_ID in .env');
  process.exit(1);
}

const bot = new RumbleDiscordBot(token, clientId);
await bot.registerCommands(guildId);
console.log('Done.');
process.exit(0);
