# WordTrap mobile app: build brief

This file briefs an AI coding assistant (Android Studio, or any other) that is building the native Android app for WordTrap. Put it at the root of the `wordtrap` repository and tell the assistant to read it first.

**How to use this brief.** The game server and website already exist in this repository and are live. This brief explains what they do and what the app must do. Wherever this brief and the code disagree, **the code is right**: read the files named in section 4 and tell the developer about the difference. Never invent a server route, a field name or a game rule.

---

## 1. Hard rules (from the Solana Mobile hackathon track)

1. **Start from an official template.** Scaffold with `npx solana-mobile@latest create` and pick a template from templates.solanamobile.com (Expo, React Native or Kotlin). Keep the template's Mobile Wallet Adapter code; build on it.
2. **Native Android only.** No WebView of the website anywhere in the app. Wrapped web apps are rejected.
3. **A working wallet flow.** The app must connect and sign through Mobile Wallet Adapter (MWA). Judges install the APK and run connect and sign themselves, with a real wallet app or the Fake Wallet.
4. **Works against Solana devnet.**
5. **Deliverables:** public repository, an installable APK, and a short video of the wallet flow.
6. **Claim nothing that is not in the code.** The README must list what uses MWA, with file paths.
7. Judges want an app that makes sense on a phone. See section 9.

Put the app in `apps/mobile-seeker`. The old `apps/mobile` folder is an abandoned scaffold; ignore it.

---

## 2. What WordTrap is

An AI streamer agent called **Byte** (from bytearena.fun) plays a word-survival game by calling our server over HTTP, and talks through its choices live. People watching can bet on the run in two ways.

### The game Byte plays

- Byte must clear **7 tiles**. Each tile has a prompt (for example "Name three animals at a farm") and a visible **hand** of up to 10 word cards.
- A tile is cleared by playing the number of cards it needs, one card per move.
- Byte has a **fuse** that starts at **180** and burns only when Byte acts, never in real time:
  play a word 5, buy a hint 3, challenge a word 8, defuse (skip) a tile 20 (two uses), pass 10.
- Clear all 7 tiles and Byte **escapes**. Run out of fuse, or reach turn 60, and Byte is **dead**.
- The run's status is `live`, then `escaped` or `dead`.

### The two sides for viewers

**Trap setters.** A room has **4 seats**. A seated player secretly stakes money on a word they think Byte will play on an upcoming tile. That is a **mine**.
- If Byte plays that word while the mine is armed, the mine **goes off**: Byte loses 22 fuse, and the setter gets the stake back plus a bonus of **twice the stake**, so a mine pays 3 times its stake. The bonus comes from the backers' pool.
- If Byte never plays the word, the stake is lost to the backers' pool.
- Bots fill empty seats so every room has mines.

**Backers.** A backer puts money into the room's **pool**, betting that Byte avoids the mines.
- Bonuses for mines that go off are paid out of the pool during the run.
- Stakes from mines that never went off join the pool **when the run ends**.
- Backers then split the pool in proportion to what each put in.
- Backing closes when Byte clears its first tile, or at turn 6, whichever comes first.

**One side per run.** In a single run a player is either a setter or a backer, never both. The server enforces this and answers with a plain sentence when refused. Backers can watch but see no planting controls.

### Fairness rules (the server enforces all of these)

- **Hidden words.** A mine is stored as a hash, so nobody (not Byte, not the server) knows the word until it is played and revealed. See section 6.
- **Arming.** A mine arms on the turn after it is planted.
- **Safe card.** Each hand has exactly one card that can never be mined.
- **One penalty per word.** However many mines sit on a word, it costs Byte 22 fuse once; every setter is still paid.
- **Shield.** After two mines go off on one tile, nothing more fires on that tile.
- **Up next.** The next tile's prompt and cards are visible early, so setters can plant ahead.
- **Bonus cap.** Bonuses can never exceed what is in the pool.

### Money

- Amounts are US dollars of USDC, stored as integer **micro-dollars** (1 dollar = 1,000,000). Never use floating point for money. Format for display only.
- Stake choices for a mine: $0.10, $0.25, $0.50, $1 (smallest allowed stake $0.05).
- Each player has a **game balance** held by the server. Stakes come out of it; winnings go into it.

---

## 3. How the system is built

```
Byte Arena (Byte, the AI) ──HTTP──┐
Website (lobby, board, funds) ────┼──>  WordTrap server (Node, on Render)
This mobile app ──────────────────┘        │
                                           ├─ Supabase: balances, deposits, profiles, runs, decks
                                           ├─ Solana devnet: USDC deposits and withdrawals, treasury wallet
                                           └─ Solana program "wordtrap" (devnet, commit-reveal rules)
```

- **One server, many screens.** Byte, the website and this app all talk to the same server. A player on the app and a player on the website can be in the same room.
- **Live address:** `https://wordtrap.onrender.com`. Keep it in one config constant.
- The server is on a free tier and can take up to a minute to wake. Show "Waking the server…" and retry with backoff.
- Runs are saved after every turn, so a server restart pauses a run for a few seconds and then continues.
- Devnet program id: `2f3m7iDZvMhZFfMeBi2GbhmmX9G9AcdekNtaDWMoMZNE`. Be honest in the README: on the live server the game's mine bookkeeping runs on a mock chain, while USDC deposits and withdrawals are real devnet transfers.

### What the website does that the app does NOT need

The website has Google sign-in and wallets through Pollar, real USDC funding, cash-out, and a funds page. **Leave all of that out of the first version of the app.** In the app, players sign in with their own Solana wallet through MWA and play with test funds.

---

## 4. Files to read before writing code

| File | Why |
|---|---|
| `packages/shared/src/index.ts` | Exact types for the game state, rooms, events. The source of truth for field names |
| `apps/watch/index.html` | The working board: how the spectate feed is polled and rendered, how seats, planting, reveal and backing are called, how the pool lines are computed |
| `apps/watch/play.html` | The working lobby: rooms list, quick play, start a room, join by code |
| `apps/watch/identity.js` | How identity, display names and error sentences are handled |
| `apps/server/src/main.ts` | Every route, its inputs, outputs and errors |
| `apps/server/src/rooms.ts`, `match.ts`, `runs.ts` | Room, seat and run rules |
| `docs/ARCHITECTURE.md`, `README.md` | Overview and environment |
| `docs/design_reference/` | The design pictures, including the phone screens |

---

## 5. Server routes the app uses

All JSON. Read exact shapes from the files above.

**Rooms and runs**
- `GET  /api/v1/rooms` : live rooms (Byte's name, turn, fuse, seats, people)
- `POST /api/v1/rooms` : start a room played by the house Byte
- `POST /api/v1/rooms/quick` : join the first room with a free seat
- `GET  /api/v1/current` : the current live run, if any
- `GET  /runs/:id/spectate?after=<cursor>` : the live feed of a run. Poll it. It returns board snapshots, events, Byte's speech and a live `room` object
- `GET  /runs/:id/my-position` : my side, seat and stakes in this run, and what I may do. Answers 200 even when signed out

**Playing**
- `POST /runs/:id/seat` : take or leave a seat
- `POST /runs/:id/plant-fiat` : plant a mine (send the commitment hash and stake, never the word)
- `POST /runs/:id/reveal-fiat` : reveal my word after it has been played
- `POST /runs/:id/back-fiat` : back Byte

**Identity**
- `GET /api/v1/profile`, `PUT /api/v1/profile` : display name

**Wallet sign-in for the app (to be added to the server; see section 7)**
- `POST /api/v1/auth/wallet/challenge`
- `POST /api/v1/auth/wallet/verify`

Server errors are plain sentences written for players. Show them as they are.

---

## 6. Hidden words: commit and reveal

The app must reproduce what the website does, exactly. Read the planting code in `apps/watch/index.html` and copy its steps. In outline:

1. The player types a word. The app normalises it the same way the website does (case, trimming).
2. The app makes a random **salt** and computes a SHA-256 **commitment** over a fixed prefix, the word, the salt and a public key, in the same byte order as the website. (The on-chain scheme is `sha256("wordtrap:v1" | word | salt | setter_pubkey)`; for server-held balances the website binds the treasury's public key. Use whatever the website's code does.)
3. The app sends only the commitment and the stake to `plant-fiat`.
4. The app stores the word and salt securely on the device (encrypted storage), keyed by run and commitment. If they are lost, the mine cannot be revealed.
5. While watching the run, when the feed shows the word was played, the app calls `reveal-fiat` with the word and salt. The server checks the hash and pays out.
6. The app must attempt reveals on its own whenever the run is open on screen and again when the app returns to the foreground.

Write a unit test that the app's commitment for a known word and salt equals the website's.

---

## 7. Sign-in with Mobile Wallet Adapter

This is the flow the judges test, so it must be solid.

1. **Connect:** MWA `authorize` on devnet. Keep the auth token so the session can be reauthorised.
2. **Sign in:** ask the server for a challenge, have the wallet **sign that message** with MWA, send the signature back, receive a session token. Send the token on every later request the way the website sends its identity.
3. Show the short wallet address (`BhPm…aJ6V` style) as the player's name until they set one. Never ask for a name again once set.
4. **Sign out:** deauthorise and clear the session.

**Server endpoints to add** (in `apps/server`, with tests):
- `POST /api/v1/auth/wallet/challenge {address}` returns a one-time message containing the domain `wordtrap`, the address, a random nonce and an expiry 5 minutes ahead.
- `POST /api/v1/auth/wallet/verify {address, signature}` verifies the ed25519 signature over that exact message, allows each nonce once, and returns a session token whose identity is the wallet address (the same kind of identity the website already uses for wallet players).
- Wallet players in the app get the same test funds guests get, labelled "test funds".
- Tests: valid signature, wrong signature, reused nonce, expired challenge, wrong address.

Optional second MWA flow, only if time allows: sign and send a devnet transaction (for example a small USDC transfer to the treasury address from `GET /api/v1/treasury`).

---

## 8. Screens

Bottom tab bar with three tabs: **Rooms**, **Watch**, **Me**. Portrait only.

### Connect (first launch, and when signed out)
Logo, one sentence ("Byte plays. You plant the mines."), a **Connect wallet** button, then **Sign in** to sign the message. A "Just watch" link that goes to Rooms without a wallet.

### Rooms
- Title plate "Pick a room".
- A large **Quick play** button.
- Open rooms: Byte's name, "Live · turn N", four seat pips (person or bot), seats open, pool. Button **Join** if a seat is free, else **Watch**.
- Room code field with **Join**.
- Empty state: "No room is live right now" with **Start a room**.
- Pull to refresh; refresh every few seconds while visible.

### Watch (one run)
Top to bottom:
1. Fuse number and a hazard-striped bar.
2. Byte's speech bubble (latest line).
3. The 7 tiles: cleared, current, upcoming.
4. Current prompt and Byte's hand; the card just played is highlighted; the safe card is marked.
5. "Up next": next tile's prompt and cards.
6. Play-by-play, newest first, about four lines visible.
7. Pool, four lines: Backers put in, Bonuses paid, Quiet mines, In the pool now. While live, add "Quiet mines join the pool when the run ends."

A dock at the bottom depends on `my-position`:
- Not signed in: "Connect wallet to play".
- Signed in, no side yet: **Set traps** and **Back Byte**.
- Seated: **Set a trap**, and "Your mines" count.
- Backer: a banner "You backed Byte with $X. In the pool now $Y". No planting controls.

Poll the feed about every 1.5 seconds using the `after` cursor. Stop when the screen is not focused; resume on return. Render only when something changed.

### Set a trap (bottom sheet)
Pick one upcoming tile, type a word, pick a stake, button "Plant for $0.25 · win $0.75". Below: my mines in this run with their state (armed, went off, quiet).

### Back Byte (bottom sheet)
Amount chips, button "Back Byte with $1". If backing is closed, say so and offer no button.

### Boom (full screen, when my mine goes off)
Yellow starburst, red tilted "BOOM!" plate, a card "Oly played KETTLE. That was your mine. +$0.75 to your game balance". Plays once, under a second, then dismisses on tap.

### Me
Display name with "Change name", wallet address with copy, game balance (test funds), light/dark switch, sign out, app version.

Every list has loading, empty and error states. Every button has pressed and disabled states.

---

## 9. What makes it a phone app

Build at least the first two.
- **Haptics:** a strong buzz when my mine goes off; a light tick when Byte plays a card.
- **Notification:** a local notification "Your mine went off: +$0.75" when a reveal succeeds while the app is in the background or on another tab.
- **Share a room:** the system share sheet with the room link `https://wordtrap.onrender.com/play?room=<code>`.
- **Keep awake** while the Watch screen is open.

---

## 10. Design system ("shonen")

Manga-panel look. Match `docs/design_reference` phone pictures.

| Token | Light | Dark |
|---|---|---|
| board (background) | `#FFFDF7` | `#14121A` |
| text | `#14121A` | `#FFFDF7` |
| soft text | `#4A4658` | `#B9B4CC` |
| sheet (cards) | `#FFFFFF` | `#1F1C2B` |
| hard shadow | `#14121A` | `#2D5BFF` |
| red | `#FF2E4C` | same |
| red text | `#D4183A` | `#FF5C74` |
| yellow | `#FFD60A` | same |
| blue | `#2D5BFF` | same |
| blue text | `#2D5BFF` | `#8FA9FF` |
| ink (on yellow) | `#14121A` | same |

- **Shapes:** 3 px solid outlines, hard offset shadows with no blur, square corners everywhere, slight tilts (1 to 4 degrees) on key cards and the title plate.
- **Type:** Barlow Condensed 800 for headings and numbers, Barlow 400/500/600 for text. Alfa Slab One only for the BOOM plate. No monospace, no all-caps labels.
- **Colour roles:** yellow for the player's own money and the current tile; red for the main action and danger; blue for Byte and backing.
- **Motion:** short and snappy, transform and opacity only, nothing looping. Respect the system's reduce-motion setting.
- **Tab icons:** line icons with square caps: door (Rooms), eye (Watch), person (Me). The active tab's icon sits on a tilted yellow tile.
- **Logo:** `brand/wordtrap-logo-1024.png` for the app icon; wordmarks in `brand/`.
- Follow the phone's light or dark setting, with a manual switch on Me.

---

## 11. Build order and definition of done

Work in this order. Stop after each step and say what to test.

1. Server wallet sign-in endpoints with tests.
2. Scaffold from the official template; app icon, theme, fonts, tabs.
3. Connect and Sign in with MWA against the live server.
4. Rooms.
5. Watch, read-only.
6. Seat, Set a trap (commit, plant, automatic reveal), Back Byte.
7. Boom, haptics, notification.
8. Release APK and install instructions.

**Done means:**
- A judge can install the APK, connect a wallet, sign the sign-in message, join a room and plant a mine on devnet.
- No WebView. No crash on a cold server. No name prompt after the first.
- README lists every MWA call with its file path, and how to build the APK.

**Test checklist on a real Android phone**
- Connect with Phantom or Solflare set to devnet; cancel once and check the app recovers.
- Sign in; kill and reopen the app; still signed in.
- Join a room from Rooms; see the same turn as the website shows.
- Plant a $0.25 mine; game balance drops; mine shows as armed next turn.
- Mine goes off: Boom, buzz, notification, balance rises.
- Back Byte in another room; planting controls disappear; banner shows.
- Airplane mode for 10 seconds: "Reconnecting…", then recovers.

**60-second demo video script**
1. Open the app, tap Connect wallet, approve in the wallet, sign the message.
2. Rooms: tap Quick play.
3. Watch: Byte speaking, tiles moving.
4. Set a trap: pick a tile, type a word, plant.
5. Byte plays it: Boom and the payout.
6. Me: the wallet address and balance.

---

## 12. Do not

- Do not add a WebView, open the website for core actions, or wrap the site.
- Do not invent endpoints or fields; ask when something is missing.
- Do not put any secret, API key or private key in the app or the repository.
- Do not use floating point for money.
- Do not describe an integration in the README that is not in the code.
