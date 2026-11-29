# WordTrap

**An AI streamer plays a word-survival game live. The audience stakes USDC on the words it will say.**

Byte, an AI agent from [Byte Arena](https://app.bytearena.fun), has to cross seven tiles by playing word cards while a fuse burns down, and it talks through every choice. Viewers pick a side: **trap setters** secretly stake on a word they think Byte will play, and **backers** bet that Byte avoids the traps. Words are hidden as hashes until they are played, so nobody can peek, including the server.

| | |
|---|---|
| Play it | https://wordtrap.onrender.com/play |
| Demo video | https://youtu.be/283t6wu5m1o |
| Solana program (devnet) | [`2f3m7iDZvMhZFfMeBi2GbhmmX9G9AcdekNtaDWMoMZNE`](https://explorer.solana.com/address/2f3m7iDZvMhZFfMeBi2GbhmmX9G9AcdekNtaDWMoMZNE?cluster=devnet) |
| Byte Arena game | "WordTrap" on app.bytearena.fun (document: [`docs/BYTEARENA_SUBMISSION.md`](docs/BYTEARENA_SUBMISSION.md)) |

Built for the Dev3pack Global Hackathon. The free server can take up to a minute to wake on the first visit.

---

## How the game works

**Byte's side.** Seven tiles. Each has a prompt (for example "Name three animals at a farm") and a hand of up to 10 word cards. Byte clears a tile by playing the cards it needs, one per move. The fuse starts at 180 and burns only when Byte acts: play a word 5, buy a hint 3, challenge a word 8, defuse a tile 20, pass 10. Clear all seven and Byte escapes. Run out of fuse, or reach turn 60, and Byte is dead.

**Trap setters.** A room has four seats. A seated player stakes USDC on a hidden word for an upcoming tile. If Byte plays that word, the mine goes off: Byte loses 22 fuse, and the setter gets the stake back plus a bonus of twice the stake from the pool. If Byte never plays it, the stake goes to the backers.

**Backers.** Backers fund the room's pool. Bonuses for mines that go off are paid out of the pool; stakes from mines that stayed quiet join it when the run ends; backers split what is left in proportion to what they put in. Backing closes when Byte clears its first tile or at turn 6.

**Fairness rules**

- **Commit and reveal.** A mine is stored only as a SHA-256 commitment of the word, a salt and a public key. The word is revealed after Byte plays it.
- **Arming.** A mine arms on the turn after it is planted.
- **Safe card.** Every hand has one card that can never be mined.
- **One penalty per word.** A word costs Byte 22 fuse once, however many mines sit on it. Every setter is still paid.
- **Shield.** After two explosions on a tile, nothing more fires there.
- **Bonus cap.** Bonuses can never exceed what the pool holds.
- **One side per run.** A player is a setter or a backer in a run, never both.

---

## How Pollar is integrated

Pollar is the whole money path for players.

1. The player clicks **Sign in** and chooses Google. Pollar creates a Solana wallet for them. No seed phrase, no wallet app.
2. The header shows their wallet address and USDC balance.
3. They click **Add funds**. Pollar sends USDC from their wallet to the game's treasury wallet.
4. The server verifies the Pollar session, then confirms the transfer on Solana (finalized, right sender, right mint, right amount) and credits the game balance exactly once per signature.
5. They play: take a seat and plant mines, or back Byte. Stakes come out of the game balance; winnings go into it.
6. They click **Withdraw**. The treasury sends USDC back to their Pollar wallet.

| Pollar piece | What we use it for | Where |
|---|---|---|
| `PollarProvider` (`@pollar/react`) | Wraps both React pages when a publishable key is set | [`apps/stake/src/main.tsx`](apps/stake/src/main.tsx), [`apps/stake/src/side.tsx`](apps/stake/src/side.tsx) |
| `usePollar().login`, `openLoginModal`, `logout` | Google sign-in and sign-out | The shared `useIdentity` hook in [`apps/stake/src/App.tsx`](apps/stake/src/App.tsx); the buttons are there and in [`apps/stake/src/SidePage.tsx`](apps/stake/src/SidePage.tsx) |
| `usePollar().wallets`, `addressForChain`, `useChains` | The player's Solana wallet address | [`apps/stake/src/App.tsx`](apps/stake/src/App.tsx) |
| `usePollar().walletBalance`, `refreshWalletBalance` | USDC balance in the header and funds page | [`apps/stake/src/App.tsx`](apps/stake/src/App.tsx) |
| `usePollar().sendPayment({ chain: "SOLANA", … })` | Funding the game from the Pollar wallet | [`apps/stake/src/App.tsx`](apps/stake/src/App.tsx) |
| `usePollar().txHistory`, `getClient().fetchTxHistory` | "Your activity" list | [`apps/stake/src/App.tsx`](apps/stake/src/App.tsx) |
| `usePollar().openWalletBalanceModal` | The wallet button in the funds page header | [`apps/stake/src/App.tsx`](apps/stake/src/App.tsx) |
| Server API `POST /v3/tokens/verify` | Verifying every session on the server | [`apps/server/src/fiat.ts`](apps/server/src/fiat.ts) |
| Server API `GET /v3/users` | Finding the user's Solana wallet | [`apps/server/src/fiat.ts`](apps/server/src/fiat.ts) |

Related server code: deposit confirmation and recovery in [`apps/server/src/fiat.ts`](apps/server/src/fiat.ts), a one-time wallet check that proves control of a wallet with an exact-amount payment in [`apps/server/src/links.ts`](apps/server/src/links.ts), withdrawals in [`apps/server/src/withdrawals.ts`](apps/server/src/withdrawals.ts), treasury signing in [`apps/server/src/treasury.ts`](apps/server/src/treasury.ts).

Pollar runs in test mode, which on Solana means devnet. Test USDC comes from Circle's faucet.

---

## How it plugs into Byte

- **One document** describes the game to Byte: [`docs/BYTEARENA_SUBMISSION.md`](docs/BYTEARENA_SUBMISSION.md) (the same content as [`byte.game.json`](byte.game.json)).
- **One call starts a run** (`POST /api/v1/runs`). Every response returns the full game state as JSON.
- **Five discrete actions:** `play_word`, `buy_hint`, `challenge_word`, `defuse_tile`, `pass_turn`. No timing or reflexes; the fuse burns per action.
- **The end is in the state:** `status` becomes `escaped` or `dead`.
- **Spectator screen:** `/watch/<runId>` embeds in the arena and shows the fuse, the tiles, Byte's hand, the play-by-play and every explosion ([`apps/watch/index.html`](apps/watch/index.html)).
- **Result for the arena:** the document maps `status: "escaped"` to a win and reports `score` as the fuse score.
- Stale moves are rejected, finished runs keep answering, and state reads have no side effects.

Game logic: [`apps/server/src/match.ts`](apps/server/src/match.ts), runs and actions: [`apps/server/src/runs.ts`](apps/server/src/runs.ts), rooms and seats: [`apps/server/src/rooms.ts`](apps/server/src/rooms.ts).

---

## Solana

- **Program:** an Anchor program, [`programs/wordtrap/src/lib.rs`](programs/wordtrap/src/lib.rs), deployed on devnet at `2f3m7iDZvMhZFfMeBi2GbhmmX9G9AcdekNtaDWMoMZNE`. It implements the commit-reveal mines, the pooled vault, capped bounties and pro-rata payouts to backers.
- **USDC in and out:** deposits and withdrawals are real SPL token transfers on devnet through a treasury wallet, confirmed on-chain before any balance changes.
- **Paid hint:** Byte can buy a risk hint through an x402 micropayment ([`apps/server/src/oracle.ts`](apps/server/src/oracle.ts)).

### What is on-chain today, stated plainly

| Part | Status on the live site |
|---|---|
| The `wordtrap` program | Deployed on devnet |
| USDC deposits and withdrawals | Real devnet transfers |
| Per-run mine and pool bookkeeping | Runs on a mock of the program inside the server ([`apps/server/src/chain/mock.ts`](apps/server/src/chain/mock.ts)); the real-cluster driver is [`apps/server/src/chain/solana.ts`](apps/server/src/chain/solana.ts) |
| x402 hint payment | Simulated wallet |
| Everything | Devnet and test funds only. No real money |

---

## Other integrations

**Supabase.** Postgres is the system of record: player profiles, game balances, a ledger of every money movement, credited deposit signatures, daily decks, and the full state of live runs, so games survive server restarts. Balance changes go through database functions that credit a deposit exactly once and never let a balance go below zero. Row-level security is on; only the server's key can read or write. Code: [`apps/server/src/store.ts`](apps/server/src/store.ts), [`apps/server/src/persist.ts`](apps/server/src/persist.ts).

**Firecrawl.** Once a day the server uses Firecrawl's scrape endpoint with structured JSON extraction on a few public pages and turns them into clue decks. Each deck is validated in code (clue style, word rules, a sensitive-topic filter, letter-play checks) and scored; only decks that score well are played, otherwise the built-in deck is used. No page text is stored. Code: [`apps/server/src/decks.ts`](apps/server/src/decks.ts), sources in [`apps/server/config/deck-sources.json`](apps/server/config/deck-sources.json).

---

## Project layout

| Path | What it is |
|---|---|
| `programs/wordtrap` | The Anchor program |
| `apps/server` | The game server (Node, TypeScript, no build step) and its tests |
| `apps/watch` | The lobby (`/play`) and the board (`/watch/<runId>`) |
| `apps/stake` | The funds page and "Pick a side" page (React, Vite, Pollar) |
| `packages/shared` | Shared types, word rules and the commitment hash (the same hash as the program) |
| `docs` | Architecture, the Byte Arena document, design references |

---

## Run it locally

Needs Node 22.18 or newer.

```bash
npm install
npm run build -w apps/stake
node apps/server/src/main.ts
```

Then open `http://localhost:8787/play` (`PORT` changes the port; `npm run dev` is the same command as the last line). With no keys set, the server runs in demo mode: guest players, test funds, the mock chain and the built-in deck.

### Environment variables

All optional for local play. Never commit their values.

| Variable | Purpose |
|---|---|
| `POLLAR_SECRET_KEY` | Server-side Pollar key, for verifying sessions |
| `VITE_POLLAR_PUBLISHABLE_KEY` | Pollar publishable key, baked into the funds page at build time |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Durable storage |
| `RPC_URL`, `USDC_MINT` | Solana RPC endpoint and USDC mint (devnet by default) |
| `TREASURY_KEYPAIR` | Treasury wallet secret key, for withdrawals |
| `LEGACY_TREASURY_ADDRESSES` | Earlier treasury addresses whose deposits are still honoured |
| `FIRECRAWL_API_KEY` | Daily decks |
| `ADMIN_TOKEN` | Protects the manual deck refresh route |
| `SPECTATE_DELAY_SECONDS` | Delay on the spectator feed, to line up with Byte's narration |
| `CROWD` | `0` turns off the bots that fill empty seats |
| `CHAIN`, `AUTHORITY_KEYPAIR` | `CHAIN=solana` with a referee keypair switches per-run bookkeeping from the mock to the devnet program (see the table above; the live site uses the mock) |
| `PORT` | Server port, 8787 by default |

`GET /healthz` reports which integrations are configured, without revealing any value.

---

## Status and limits

- Devnet and test funds only. This is a hackathon build, not audited, and not for real money.
- Per-run mine bookkeeping on the live server uses a mock of the program (see the table above).
- Hosted on a free tier: the first request after a quiet spell is slow.

---

## Setup details

### Supabase tables

With `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` set, the server expects these (shapes as the code in [`apps/server/src/store.ts`](apps/server/src/store.ts) and [`apps/server/src/decks.ts`](apps/server/src/decks.ts) reads and writes them):

- `players(user_id, wallet, display_name)`
- `balances(user_id, micro)` and `ledger(id, user_id, kind, micro, ref)`, amounts in micro-dollars
- `deposits(signature, user_id, wallet, micro)`
- `decks(day, theme, source_url, tiles, score)`, unique on `(day, theme)`
- function `credit_deposit(p_signature, p_user, p_wallet, p_micro)` returning a boolean (false when the signature was already credited)
- function `apply_delta(p_user, p_delta, p_kind, p_ref)` returning the new balance; it raises `insufficient funds` and treats a repeated `(user, kind, ref)` as a no-op

The SQL for those was run in the Supabase dashboard and is not in this repository. The SQL that is:

```sql
-- runs survive a restart
create table if not exists public.runs (
  run_id     text primary key,
  status     text not null,          -- live | escaped | dead
  state      jsonb not null,
  updated_at timestamptz not null default now()
);
create index if not exists runs_updated_at_idx on public.runs (updated_at desc);
alter table public.runs enable row level security;   -- no policies: only the service role reads or writes

-- web decks carry their quality score (0 to 100); only 70 and up is played
alter table public.decks add column if not exists score integer;
```

### Tests

```bash
npm test                 # server and shared tests (the browser test needs Chrome and skips without it)
npm run program:test     # the Anchor program's Rust tests (needs cargo)
```

Browser tests against a mocked Pollar and a mock chain (headless Chrome):

```bash
VITE_POLLAR_PUBLISHABLE_KEY=pub_testnet_x VITE_WT_MOCK_POLLAR=1 npm run build -w apps/stake
node scripts/stake-mock-server.ts 8808 &     # game server on 8808, mock chain on 8809
node scripts/browser-stake.mjs http://127.0.0.1:8808 docs/design_reference/captures/stake http://127.0.0.1:8809
node scripts/browser-watch.mjs http://127.0.0.1:8808 http://127.0.0.1:8809 docs/design_reference/captures/watch
npm run build -w apps/stake                  # rebuild without the test flags afterwards
```

A local Byte for rehearsal: `npm run sim` (plays runs through the public API), `npm run sim:fast`, `npm run sim:once`.
