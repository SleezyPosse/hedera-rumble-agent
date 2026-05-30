# RumbleBot — AI Battle Royale Giveaway Agent

An autonomous Discord agent, built on the **Hedera Agent Kit**, that runs themed battle-royale
giveaways with on-chain HBAR prizes. An admin configures a rumble in plain English; the agent
escrows the prize, opens entry, generates an AI-written elimination narrative round by round, and
pays the winner directly on-chain — with every step logged to **Hedera Consensus Service (HCS)**
for provable fairness.

> **Track:** Enterprise Agent + Plugin · Built with `@hashgraph/hedera-agent-kit` v4 + LangChain.

---

## Why this needs an agent (not just a script)

The LLM layer is load-bearing, not decoration:

- **Natural-language setup** — admins create a rumble by talking to the bot ("100 HBAR, 1 winner,
  underwater pirate theme, starts in 10 minutes"). The agent parses intent into a `create_rumble`
  tool call. No slash-command forms.
- **Generated narrative** — each round's eliminations, comebacks, and comedy are written live to the
  server's theme and lore, not pulled from canned templates.
- **Community feedback loop** — admins steer future narratives ("more self-eliminations, less
  generic combat, reference our mascot") and the agent applies it to every subsequent rumble.

Everything financial still settles as real on-chain transactions.

---

## Architecture

```mermaid
flowchart TD
    A[Admin @mentions bot in Discord] --> B[LangChain agent + Claude Haiku via Bedrock]
    B -->|tool call| C[Hedera Agent Kit plugin]

    subgraph Plugin["hedera-rumble-plugin (5 tools)"]
        T1[create_rumble]
        T2[confirm_funding]
        T3[run_rumble]
        T4[claim_prize]
        T5[record_feedback]
    end

    C --> T1 --> HCS[(HCS audit topic)]
    C --> T2 -->|mirror node balance check| MN[Hedera Mirror Node]
    T2 --> D[Entry button posts in Discord]
    D --> E[Auto-runner: rounds advance on a timer]
    E -->|LLM narrative per round| B
    E --> HCS
    C --> T4 -->|HBAR transfer| W[Winner wallet]
    T4 --> HCS
    C --> T5 --> FS[(Per-server feedback store)]
    FS -.->|injected into prompts| E
```

**Flow:** `create_rumble` (HCS topic + config) → `confirm_funding` (verify prize deposited) →
entry button → auto-runner advances rounds with LLM narrative → winner reveal → `claim_prize`
(on-chain payout). Every state change is written to the rumble's HCS topic.

### Components
| File | Role |
|------|------|
| `src/index.ts` | Agent wiring — Bedrock LLM, Agent Kit toolkit, Discord bot bootstrap |
| `src/plugin/` | The Hedera Agent Kit plugin and its 5 tools |
| `src/rumble-runner.ts` | Timed round engine — calls the LLM per round, applies eliminations |
| `src/narrative/generator.ts` | Builds the narrative prompt, parses elimination markers |
| `src/discord/bot.ts` | Discord gateway — entry buttons, embeds, admin gating |
| `src/config.ts` | Network selection + distributor account resolution |
| `src/store.ts` | In-memory rumble / feedback / wallet-link state |

---

## The plugin tools

1. **`create_rumble`** — parses the config, creates an HCS topic (`TopicCreateTransaction`), logs the
   config, returns funding instructions.
2. **`confirm_funding`** — checks the funding account's balance on the mirror node; opens the rumble
   once the prize is deposited.
3. **`run_rumble`** — receives LLM-generated narrative, parses `[ELIMINATED: username]` markers,
   updates survivors, logs rounds to HCS.
4. **`claim_prize`** — validates winner + single-claim, transfers HBAR to the winner, logs the payout.
5. **`record_feedback`** — merges per-server "do more / do less" guidance + pacing, injected into all
   future narrative prompts.

---

## Provable fairness

Every rumble gets a dedicated HCS topic. Creation, funding confirmation, each round's eliminations,
and the final payout are submitted as structured JSON messages. Anyone can pull the topic up on
HashScan and verify the full sequence — outcomes are auditable on-chain, not "trust me."

### Live on-chain proof (testnet)

From the demo rumble `66f5d5d1` ("chess against Sherlock Holmes"):

- **Prize payout** — 10 HBAR to the winner, verifiable on HashScan:
  <https://hashscan.io/testnet/transaction/0.0.7045829-1780160173-150134898>
- **Full audit trail** — the rumble's HCS topic, with all 8 messages (created → funding confirmed →
  4 rounds → winner → payout):
  <https://hashscan.io/testnet/topic/0.0.9100110>

The topic shows the entire giveaway — every elimination and the payout — logged immutably as it ran.

### Development & testing history (on-chain)

This agent was built and tested across the campaign window. Because every rumble writes its own HCS
topic, the testing history is itself on-chain and timestamped — HCS consensus timestamps are set by
the network and cannot be backdated:

| Date (UTC) | HCS topic | Run |
|------------|-----------|-----|
| 2026-05-26 | [`0.0.9062906`](https://hashscan.io/testnet/topic/0.0.9062906) | "pirate" rumble — full run to winners |
| 2026-05-27 | [`0.0.9069015`](https://hashscan.io/testnet/topic/0.0.9069015) | "pirate rumble with gambling" — full run incl. 1 HBAR payout |
| 2026-05-30 | [`0.0.9100110`](https://hashscan.io/testnet/topic/0.0.9100110) | "chess against Sherlock Holmes" — demo, 10 HBAR payout |

(Plus several more test topics from the May 27 iteration burst, all created by operator `0.0.7045829`.)

---

## Safeguards (misuse-of-funds protections)

Per Hedera's guidance that fund-handling agents protect against misuse:

- **Admin-only control** — the agent only acts on messages from `DISCORD_ADMIN_IDS`. Untrusted users
  cannot trigger fund movement.
- **Escrow before open** — `confirm_funding` requires the prize to be deposited and mirror-node
  verified before a rumble opens; the agent never fronts funds.
- **Winner-gated, single-claim payouts** — `claim_prize` validates winner status and blocks
  double-claims.
- **Cold-treasury option** — the prize-paying account can be split from the hot operator key via
  `DISTRIBUTOR_*` (see below), so the key the LLM signs with doesn't hold the treasury.

**Mainnet note:** this demo runs autonomously on **testnet**. For mainnet, Hedera requires a
human-in-the-loop flow on fund-handling agents — the intended path is to gate `claim_prize` behind an
explicit admin confirmation before the payout signs. The network is already a one-line toggle (below).

---

## Configuration

Copy `.env.example` → `.env` and fill in:

| Var | Purpose |
|-----|---------|
| `HEDERA_NETWORK` | `testnet` (default) or `mainnet` — switches the client and mirror node |
| `ACCOUNT_ID` / `PRIVATE_KEY` | Operator account (runs the agent, owns HCS topics). ECDSA. |
| `DISTRIBUTOR_ACCOUNT_ID` / `DISTRIBUTOR_PRIVATE_KEY` | *(optional)* dedicated prize-paying wallet; defaults to the operator |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_BEDROCK_REGION` | Claude Haiku via Bedrock |
| `DISCORD_TOKEN` / `DISCORD_CLIENT_ID` / `DISCORD_GUILD_ID` | Discord bot |
| `DISCORD_ADMIN_IDS` | Comma-separated user IDs allowed to run rumbles |
| `FILLER_COUNT` | Demo only — pad rumbles with N filler entrants (default 0) |

---

## Run it

```bash
npm install
cp .env.example .env      # fill in your values
npm run register-commands # one-time: register the /claim-prize slash command
npm start
```

Get a free testnet account (ECDSA) at <https://portal.hedera.com/dashboard> — setup is ~2 minutes.
Then @mention the bot from an admin account and describe the rumble you want.

---

## BYO-LLM

The agent uses Claude Haiku via AWS Bedrock, but the LLM is swappable — replace the
`ChatBedrockConverse` instance in `src/index.ts` with any LangChain chat model
(`ChatOpenAI`, `ChatOllama`, etc.) and the rest is unchanged.

---

## Known limitations

- **State is in-memory** (`src/store.ts`) — rumble and feedback state persist while the long-running
  process is up, but a restart clears them. Documented for a DB swap; intentionally dependency-free
  for the demo.
- **Demo runs on testnet** with autonomous payouts (see mainnet note under Safeguards).
- Haiku occasionally needs a nudge to call `create_rumble` on the first message (model routing).
