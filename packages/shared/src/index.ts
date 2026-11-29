// Shared WordTrap rules. Must stay byte-for-byte compatible with programs/wordtrap/src/lib.rs.
import { sha256 } from "@noble/hashes/sha2.js";

export const MAX_TURNS = 128;
export const MAX_WORD_LEN = 32;
export const NO_CHALLENGE = 0xffff;
const enc = new TextEncoder();
const COMMIT_DOMAIN = enc.encode("wordtrap:v1");
const WORD_DOMAIN = enc.encode("wordtrap:word");

/** The closed set of moves Byte can make (mirrors byte.game.json api.actions[].name). */
export type ActionType = "play_word" | "buy_hint" | "defuse_tile" | "challenge_word" | "pass_turn";
export const ACTIONS: ActionType[] = ["play_word", "buy_hint", "defuse_tile", "challenge_word", "pass_turn"];

/** Lowercase, strip everything that is not a-z. Returns "" if nothing usable. */
export function normalizeWord(raw: string): string {
  const w = raw.toLowerCase().replace(/[^a-z]/g, "");
  return w.length > MAX_WORD_LEN ? "" : w;
}

/** Every distinct normalized word in a chunk of speech, in order of first appearance. */
export function tokenize(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[\s\-—–/]+/)) {
    const w = normalizeWord(raw);
    if (w && !seen.has(w)) { seen.add(w); out.push(w); }
  }
  return out;
}

/** Glue words can't be mined (otherwise "the" wins every match) and aren't recorded on-chain. */
export const STOP_WORDS = new Set((
  "a an the and or but if of to in on at by for with from as is am are was were be been it its i im me my we our you your " +
  "he she they them this that these those so not no yes do does did just ok okay oh um uh hmm"
).split(" "));
export const MIN_MINE_LEN = 3;
export function isMineable(w: string): boolean {
  return isValidWord(w) && w.length >= MIN_MINE_LEN && !STOP_WORDS.has(w);
}

export function isValidWord(w: string): boolean {
  return w.length > 0 && w.length <= MAX_WORD_LEN && /^[a-z]+$/.test(w);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

export function wordHash(word: string): Uint8Array {
  return sha256(concat(WORD_DOMAIN, enc.encode(word)));
}

/** setter = 32-byte public key. salt = 32 random bytes kept secret on the setter's device. */
export function commitment(word: string, salt: Uint8Array, setter: Uint8Array): Uint8Array {
  if (!isValidWord(word)) throw new Error(`invalid word: ${word}`);
  if (salt.length !== 32 || setter.length !== 32) throw new Error("salt and setter must be 32 bytes");
  return sha256(concat(COMMIT_DOMAIN, enc.encode(word), salt, setter));
}

export function toHex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
export function fromHex(h: string): Uint8Array {
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** Mirrors trap_fired() in the program. spokenTurns = set of turns the word was said. */
export function trapFired(spokenTurns: Iterable<number>, challengedTurn: number, armedTurn: number): boolean {
  for (const t of spokenTurns) {
    if (t < armedTurn) continue;
    if (challengedTurn === NO_CHALLENGE || challengedTurn < armedTurn) return true;
    if (t < challengedTurn) return true;
  }
  return false;
}

export function bountyFor(stake: bigint, multiplierBps: number, budget: bigint): bigint {
  const extra = (stake * BigInt(multiplierBps - 10_000)) / 10_000n;
  return extra < budget ? extra : budget;
}

export function proRata(pool: bigint, amount: bigint, total: bigint): bigint {
  return total === 0n ? 0n : (pool * amount) / total;
}

// ---------- game state types (server -> Byte / watch page / mobile) ----------
// Turn-based: there are no wall-clock windows. Every action advances the turn by exactly 1 and
// burns an integer amount of fuse. Every API response carries a complete BoardState.

export interface TrapView { id: string; setter: string; stake: number; armedTurn: number; status: "armed" | "fired" | "refunded"; word?: string }

export type MatchStatus = "live" | "dead" | "escaped";

export interface BoardState {
  matchId: string;
  matchPda?: string;         // on-chain Game account (solana mode)
  treasury?: string;         // hex pubkey of the server treasury: the on-chain setter for fiat (Pollar) mines
  callsign?: string;         // Byte's callsign for this run
  /** Today's deck when the run plays one from the web: theme, where it came from, which day. Absent for the built-in deck. */
  deck?: { theme: string; sourceUrl: string; site: string; day: string };
  status: MatchStatus;
  /** True when the server closed a run Byte stopped playing (status is then "dead" and every stake was refunded). Absent otherwise. */
  abandoned?: boolean;
  turn: number;
  position: number;          // tile index Byte stands on
  tiles: { prompt: string; cleared: boolean; needed: number; played: string[] }[];
  hand: string[];            // word cards Byte may play on the current tile
  safe?: string | null;      // alias of safeCard (older readers)
  safeCard?: string | null;  // the one card on this tile that cannot be mined: playing it is never recorded as spoken
  shielded?: boolean;        // two mines went off on this tile: no more detonations until it is cleared
  // Hands are planned ahead so viewers can mine the coming tiles. Visible to Byte, not playable yet.
  nextHand?: { prompt: string; hand: string[]; safe: string | null } | null;
  nextSafeCard?: string | null;
  nextPrompt?: string | null;
  laterHand?: { prompt: string; hand: string[]; safe: string | null } | null;
  fuse: number;              // remaining fuse units
  fuseTotal: number;
  hint: Record<string, number> | null; // word -> mine risk 0..1, from the last buy_hint
  spoken: { word: string; turn: number }[];
  challenged: { word: string; turn: number }[];
  traps: TrapView[];
  backerTotal: number;       // USDC (UI units)
  trapTotal: number;
  defusesLeft: number;
  hintsBought: number;
  hintSpendUsd: number;
  score: number;             // position * 100 + max(0, fuse)
  // --- money, for the "Pick a side" page ---
  backingOpen: boolean;      // backers may still join: before the first tile clears and before turn 6
  backerCount: number;       // people backing Byte (on-chain backers plus fiat backers)
  bonusesPaid: number;       // USDC paid out of the pool to setters so far (payouts minus their stakes)
  unfiredStake: number;      // stakes of mines that can no longer fire (known once the run is over)
  poolNow: number;           // backerTotal - bonusesPaid + unfiredStake: what backers would share right now
}

export type FeedEvent =
  | { type: "state"; state: BoardState }
  | { type: "action"; action: string; detail: string; turn: number }
  | { type: "hint"; scores: Record<string, number>; costUsd: number; txSig: string }
  | { type: "trap_planted"; trap: TrapView }
  | { type: "trap_fired"; trap: TrapView; payout: number; fuseBurn: number }
  /** Two or more mines fired on the same word in one reveal wave (stacked mines = one big boom). */
  | { type: "multi_boom"; word: string; count: number; payout: number; fuseBurn: number; setters: string[]; turn: number }
  /** A seat changed hands: taken, left, or freed after quiet turns. `detail` is the sentence for the log. */
  | { type: "seat"; detail: string; turn: number; seat: number; address?: string; action: "take" | "leave" | "idle" }
  | { type: "match_end"; status: MatchStatus; reason: string };
