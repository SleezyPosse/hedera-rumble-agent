import {
  Client as DiscordClient,
  GatewayIntentBits,
  Events,
  SlashCommandBuilder,
  REST,
  Routes,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type ChatInputCommandInteraction,
  type ButtonInteraction,
  type TextChannel,
} from 'discord.js';
import type { RumbleState } from '../store.js';
import { rumbleStore, walletLinks } from '../store.js';

export class RumbleDiscordBot {
  private client: DiscordClient;
  private onClaim?: (userId: string, username: string, rumbleId: string, wallet: string) => Promise<string>;
  private onMessage?: (userId: string, username: string, channelId: string, content: string) => Promise<string>;
  private adminIds: Set<string>;

  constructor(private token: string, private clientId: string, adminIds?: string[]) {
    this.client = new DiscordClient({
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
      ],
    });
    this.adminIds = new Set(adminIds ?? []);
  }

  async registerCommands(guildId: string) {
    const commands = [
      new SlashCommandBuilder()
        .setName('claim-prize')
        .setDescription('Claim your rumble winnings')
        .addStringOption(opt =>
          opt.setName('wallet').setDescription('Your Hedera wallet (0.0.XXXXX)').setRequired(true)),
    ].map(cmd => cmd.toJSON());

    const rest = new REST().setToken(this.token);
    await rest.put(Routes.applicationGuildCommands(this.clientId, guildId), { body: commands });
    console.log(`[Discord] Commands registered for guild ${guildId}`);
  }

  setClaimHandler(handler: (userId: string, username: string, rumbleId: string, wallet: string) => Promise<string>) {
    this.onClaim = handler;
  }

  setMessageHandler(handler: (userId: string, username: string, channelId: string, content: string) => Promise<string>) {
    this.onMessage = handler;
  }

  /**
   * Post announcement for any rumble that just became 'open'.
   * Called after agent processes a message — checks all rumbles for newly opened ones.
   */
  async postPendingAnnouncements() {
    for (const [id, rumble] of rumbleStore) {
      if (rumble.config.status === 'open' && !rumble.config.messageId && rumble.config.channelId) {
        console.log(`[Discord] Posting entry button for rumble ${id} in channel ${rumble.config.channelId}`);

        // Demo mode: pad with filler entrants when FILLER_COUNT > 0 (default 0 in production)
        const fillerCount = parseInt(process.env.FILLER_COUNT || '0', 10);
        if (fillerCount > 0) {
          const fillerNames = ['BlackbeardJr', 'CaptainNemo', 'DavyBones', 'SharkBait', 'SeaDoggo'];
          for (const name of fillerNames.slice(0, fillerCount)) {
            if (!rumble.entrants.some(e => e.discordUsername === name)) {
              rumble.entrants.push({
                discordUserId: `filler_${name.toLowerCase()}`,
                discordUsername: name,
                eliminated: false,
              });
            }
          }
          console.log(`[Discord] Demo mode: added ${Math.min(fillerCount, fillerNames.length)} filler participants`);
        }

        await this.postAnnouncement(rumble.config.channelId, rumble);
      }
    }
  }

  async start() {
    // Button clicks + slash commands
    this.client.on(Events.InteractionCreate, async (interaction) => {
      if (interaction.isButton() && interaction.customId.startsWith('rumble_enter_')) {
        await this.handleEntry(interaction);
        return;
      }
      if (interaction.isChatInputCommand() && interaction.commandName === 'claim-prize') {
        await this.handleClaim(interaction);
        return;
      }
    });

    // Admin messages — route through LLM agent
    this.client.on(Events.MessageCreate, async (message) => {
      // Ignore bot messages
      if (message.author.bot) return;

      // Only respond when mentioned by an admin
      const mentioned = message.mentions.has(this.client.user!);
      const isAdmin = this.adminIds.has(message.author.id);

      if (!mentioned || !isAdmin) return;
      if (!this.onMessage) return;

      // Strip the bot mention from the message content
      let content = message.content.replace(/<@!?\d+>/g, '').trim();
      if (!content) return;

      // Show typing indicator while agent thinks
      await message.channel.sendTyping();
      const typingInterval = setInterval(() => message.channel.sendTyping(), 8000);

      try {
        const response = await this.onMessage(
          message.author.id,
          message.author.displayName || message.author.username,
          message.channelId,
          content,
        );

        clearInterval(typingInterval);

        // Skip reply if handler returned empty (embed already posted)
        if (!response) return;

        // Split long responses into 2000-char chunks (Discord limit)
        const chunks = response.match(/[\s\S]{1,1900}/g) ?? ['Done.'];
        for (const chunk of chunks) {
          await message.reply(chunk);
        }
      } catch (err) {
        clearInterval(typingInterval);
        await message.reply(`❌ Error: ${err instanceof Error ? err.message : 'Unknown error'}`);
      }
    });

    // Prevent unhandled Discord API errors from crashing the process
    this.client.on('error', (err) => {
      console.error('[Discord] Client error (non-fatal):', err.message);
    });

    await this.client.login(this.token);
    console.log(`[Discord] Bot online as ${this.client.user?.tag}`);
  }

  /**
   * Post the rumble announcement with entry button.
   */
  async postAnnouncement(channelId: string, rumble: RumbleState): Promise<string | null> {
    const channel = await this.client.channels.fetch(channelId) as TextChannel | null;
    if (!channel) return null;

    const startsAtUnix = Math.floor(rumble.config.startsAt / 1000);

    const embed = new EmbedBuilder()
      .setTitle(`⚔️ RUMBLE — ${rumble.config.theme.toUpperCase()}`)
      .setDescription([
        `**Prize:** ${rumble.config.prizeHbar} HBAR split among ${rumble.config.winnerCount} winners`,
        `**Starts:** <t:${startsAtUnix}:F> (<t:${startsAtUnix}:R>)`,
        `**Max:** ${rumble.config.maxParticipants} participants`,
        '',
        rumble.config.lore ? `*${rumble.config.lore.slice(0, 200)}*` : '',
        '',
        `Click the button below to enter!`,
      ].filter(Boolean).join('\n'))
      .setColor(0x6366f1)
      .setFooter({ text: `Rumble ${rumble.config.id} • HCS: ${rumble.config.hcsTopicId}` })
      .setTimestamp();

    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`rumble_enter_${rumble.config.id}`)
        .setLabel(`⚔️ ENTER (0/${rumble.config.maxParticipants})`)
        .setStyle(ButtonStyle.Primary),
    );

    const msg = await channel.send({ embeds: [embed], components: [row] });
    rumble.config.messageId = msg.id;
    return msg.id;
  }

  /**
   * Handle entry button click.
   */
  private async handleEntry(interaction: ButtonInteraction) {
    const rumbleId = interaction.customId.replace('rumble_enter_', '');
    const rumble = rumbleStore.get(rumbleId);

    if (!rumble) {
      await interaction.reply({ content: '❌ Rumble not found.', flags: 64 });
      return;
    }

    if (rumble.config.status !== 'open') {
      await interaction.reply({ content: `❌ Rumble is ${rumble.config.status}.`, flags: 64 });
      return;
    }

    if (rumble.entrants.length >= rumble.config.maxParticipants) {
      await interaction.reply({ content: '❌ Rumble is full!', flags: 64 });
      return;
    }

    const userId = interaction.user.id;
    const username = interaction.user.displayName || interaction.user.username;

    if (rumble.entrants.some(e => e.discordUserId === userId)) {
      await interaction.reply({ content: '✅ You\'re already in!', flags: 64 });
      return;
    }

    // Add entrant
    rumble.entrants.push({
      discordUserId: userId,
      discordUsername: username,
      eliminated: false,
    });

    // Reply first (acknowledges the interaction), then update button label
    await interaction.reply({
      content: `⚔️ You're in! ${rumble.entrants.length}/${rumble.config.maxParticipants} warriors entered.`,
      flags: 64, // ephemeral
    });

    // Update button label with count (separate message edit, not interaction response)
    await this.updateEntryCount(interaction, rumble);
  }

  /**
   * Update the entry button to show current count.
   */
  private async updateEntryCount(interaction: ButtonInteraction, rumble: RumbleState) {
    try {
      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`rumble_enter_${rumble.config.id}`)
          .setLabel(`⚔️ ENTER (${rumble.entrants.length}/${rumble.config.maxParticipants})`)
          .setStyle(ButtonStyle.Primary),
      );
      await interaction.message.edit({ components: [row] });
    } catch {
      // Non-fatal
    }
  }

  /**
   * Handle /claim-prize command.
   */
  private async handleClaim(interaction: ChatInputCommandInteraction) {
    const wallet = interaction.options.getString('wallet', true);

    if (!/^0\.0\.\d+$/.test(wallet)) {
      await interaction.reply({ content: '❌ Invalid wallet format. Use 0.0.XXXXX', flags: 64 });
      return;
    }

    if (!this.onClaim) {
      await interaction.reply({ content: '❌ Claim handler not configured.', flags: 64 });
      return;
    }

    await interaction.deferReply({ flags: 64 });

    const userId = interaction.user.id;
    const username = interaction.user.displayName || interaction.user.username;

    // Find all unclaimed wins for this user across all rumbles
    const unclaimed: Array<{ rumbleId: string; prizeHbar: number }> = [];
    for (const [id, rumble] of rumbleStore) {
      if (rumble.config.status !== 'completed') continue;
      for (const winner of rumble.winners) {
        if (winner.discordUserId === userId && !winner.claimed) {
          unclaimed.push({ rumbleId: id, prizeHbar: winner.prizeHbar });
        }
      }
    }

    if (unclaimed.length === 0) {
      await interaction.editReply({ content: '❌ You have no unclaimed prizes.' });
      return;
    }

    // Claim each one
    const results: string[] = [];
    for (const { rumbleId, prizeHbar } of unclaimed) {
      try {
        const result = await this.onClaim(userId, username, rumbleId, wallet);
        results.push(`✅ **${prizeHbar} HBAR** from rumble \`${rumbleId}\` — ${result}`);
      } catch (err) {
        results.push(`❌ Rumble \`${rumbleId}\` (${prizeHbar} HBAR) — ${err instanceof Error ? err.message : 'failed'}`);
      }
    }

    await interaction.editReply({ content: results.join('\n\n') });
  }

  /**
   * Post rumble events to channel.
   */
  async postEvents(channelId: string, events: string[], round: number) {
    const channel = await this.client.channels.fetch(channelId) as TextChannel | null;
    if (!channel) return;

    const embed = new EmbedBuilder()
      .setTitle(`⚔️ Round ${round}`)
      .setDescription(events.join('\n\n'))
      .setColor(0xff4444)
      .setTimestamp();

    await channel.send({ embeds: [embed] });
  }

  /**
   * Post winner announcement.
   */
  async postWinners(channelId: string, rumbleId: string, winners: Array<{ username: string; prizeHbar: number }>) {
    const channel = await this.client.channels.fetch(channelId) as TextChannel | null;
    if (!channel) return;

    const winnerList = winners.map((w, i) =>
      `${i + 1}. **${w.username}** — ${parseFloat(w.prizeHbar.toFixed(2))} HBAR`
    ).join('\n');

    const embed = new EmbedBuilder()
      .setTitle('🏆 RUMBLE COMPLETE!')
      .setDescription([
        `The last warriors standing claim victory!\n`,
        winnerList,
        '',
        `Claim your prize: \`/claim-prize wallet:0.0.XXXXX\``,
        `You have 48h to claim.`,
      ].join('\n'))
      .setColor(0xffd700)
      .setTimestamp();

    await channel.send({ embeds: [embed] });
  }

  /**
   * Send a raw embed to a channel. Used by rumble-runner for round posts.
   */
  async sendEmbed(channelId: string, embed: EmbedBuilder) {
    const channel = await this.client.channels.fetch(channelId) as TextChannel | null;
    if (!channel) return;
    await channel.send({ embeds: [embed] });
  }

  async stop() {
    this.client.destroy();
  }
}
