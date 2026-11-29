// Which rooms are really playing. A run is playing (Byte acted in the last 90 s), stalled (90 s to 10 min), abandoned
// (10 min: closed by the sweep, every stake refunded once) or ended. The lobby list carries the state, quick play only
// picks playing rooms, house rooms nobody watches are closed, and old restored runs are swept at startup.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitment, toHex } from "@wordtrap/shared";
import { MockChain } from "../src/chain/mock.ts";
import { createApp } from "../src/main.ts";
import { activityOf, STALLED_MS, ABANDONED_MS, HOUSE_IDLE_MS } from "../src/runs.ts";
import { ABANDONED_LINE } from "../src/match.ts";
import { MemoryRunStore } from "../src/persist.ts";

const hdr = (user: string, extra: Record<string, string> = {}) => ({ "content-type": "application/json", "x-user": user, ...extra });
const salt = new Uint8Array(32).fill(4);
async function boot(opts: Record<string, unknown> = {}) {
  const app = createApp({ sim: false, makeChain: async () => new MockChain(), ledgerPath: null, cfg: { tiles: 3 }, spectateDelay: 0, bots: false, firecrawl: null, datamuse: null, curatedDecks: [], ...opts });
  const port = await app.listen(0); const base = `http://127.0.0.1:${port}`;
  const startRun = async (callsign = "Oly") => { const r = await fetch(`${base}/api/v1/runs`, { method: "POST", body: JSON.stringify({ callsign }) }).then((x) => x.json()); return { ...r, auth: { "content-type": "application/json", authorization: `Bearer ${r.apiKey}` } }; };
  const rooms = () => fetch(`${base}/api/v1/rooms`).then((r) => r.json());
  const balance = async (u: string) => (await fetch(`${base}/api/v1/fiat/balance`, { headers: hdr(u) }).then((r) => r.json())).balanceMicro as number;
  const credit = (u: string) => fetch(`${base}/dev/credit`, { method: "POST", headers: hdr(u), body: JSON.stringify({ amount: 10 }) });
  const stake = async (runId: string, state: any, setter: string, backer: string) => {
    await credit(setter); await credit(backer);
    const seat = await fetch(`${base}/runs/${runId}/seat`, { method: "POST", headers: hdr(setter), body: JSON.stringify({ action: "take" }) }).then((r) => r.json());
    const key = Uint8Array.from(Buffer.from((await fetch(`${base}/api/v1/treasury`).then((r) => r.json())).pubkeyHex, "hex"));
    const word = state.nextHand.hand.find((w: string) => w !== state.nextHand.safe);
    assert.equal((await fetch(`${base}/runs/${runId}/plant-fiat`, { method: "POST", headers: hdr(setter, { "x-seat-token": seat.token }), body: JSON.stringify({ commitmentHex: toHex(commitment(word, salt, key)), stake: 1 }) })).status, 200);
    assert.equal((await fetch(`${base}/runs/${runId}/back-fiat`, { method: "POST", headers: hdr(backer), body: JSON.stringify({ amount: 2 }) })).status, 200);
  };
  return { app, base, startRun, rooms, balance, credit, stake };
}

test("activity: playing, then stalled after 90 s, playing again on an action, abandoned after 10 min: closed by the sweep, stakes refunded once, Byte still gets the final state", async () => {
  const t = await boot();
  try {
    const { runId, auth, state } = await t.startRun();
    const run = t.app.runs.get(runId)!;
    await t.stake(runId, state, "guest-SETTER11", "guest-BACKER11");
    assert.equal(activityOf(run), "playing");
    assert.deepEqual((await t.rooms()).map((r: any) => [r.runId, r.state, r.canSeat]), [[runId, "playing", true]]);
    // 90 seconds without an action: stalled, listed, no seat to take
    run.lastActionAt = Date.now() - STALLED_MS - 1000;
    assert.equal(activityOf(run), "stalled");
    const row = (await t.rooms())[0]; assert.equal(row.state, "stalled"); assert.equal(row.canSeat, false); assert.equal(row.lastActionAt, run.lastActionAt);
    assert.deepEqual(await t.app.sweep(), [], "a stalled run is left alone");
    // an accepted action makes it playing again
    const acted = await fetch(`${t.base}/api/v1/runs/${runId}/pass`, { method: "POST", headers: auth, body: JSON.stringify({ turn: state.turn }) }); assert.equal(acted.status, 200);
    assert.equal(activityOf(run), "playing"); assert.ok(Date.now() - run.lastActionAt < 2000);
    // a refused action (stale turn) is not activity
    const before = run.lastActionAt; run.lastActionAt = before - 5000;
    assert.equal((await fetch(`${t.base}/api/v1/runs/${runId}/pass`, { method: "POST", headers: auth, body: JSON.stringify({ turn: 1 }) })).status, 409);
    assert.equal(run.lastActionAt, before - 5000);
    // 10 minutes: abandoned. The sweep closes it and refunds the open mine and the backing in full
    run.lastActionAt = Date.now() - ABANDONED_MS - 1000;
    assert.equal(activityOf(run), "abandoned");
    assert.deepEqual(await t.rooms(), [], "an abandoned room is not listed, even before the sweep");
    assert.equal(await t.balance("guest-SETTER11"), 9_000_000); assert.equal(await t.balance("guest-BACKER11"), 8_000_000);
    assert.deepEqual(await t.app.sweep(), [runId]);
    assert.equal(await t.balance("guest-SETTER11"), 10_000_000, "mine stake refunded"); assert.equal(await t.balance("guest-BACKER11"), 10_000_000, "backing refunded");
    const refunds = t.app.ledger.history(undefined as any, 1000).filter((h) => h.reason === "refund");
    assert.equal(refunds.length, 2); assert.ok(refunds.every((h) => h.ref!.startsWith(`refund:${runId}:`)), "ledger refs");
    // once: another sweep, and the startup refund pass, change nothing
    assert.deepEqual(await t.app.sweep(), []); await t.app.startup();
    assert.equal(await t.balance("guest-SETTER11"), 10_000_000); assert.equal(await t.balance("guest-BACKER11"), 10_000_000);
    assert.equal(t.app.ledger.history(undefined as any, 1000).filter((h) => h.reason === "refund").length, 2);
    // the state says so clearly, Byte's finish rule still holds, later calls answer the final state
    const fin = await fetch(`${t.base}/api/v1/runs/${runId}/state`, { headers: auth }).then((r) => r.json());
    assert.equal(fin.status, "dead"); assert.equal(fin.abandoned, true);
    const late = await fetch(`${t.base}/api/v1/runs/${runId}/pass`, { method: "POST", headers: auth, body: JSON.stringify({}) }); assert.equal(late.status, 200);
    const lateState = await late.json(); assert.equal(lateState.status, "dead"); assert.equal(lateState.abandoned, true); assert.equal(lateState.turn, fin.turn, "nothing moves any more");
    assert.equal(activityOf(run), "ended");
    const feed = await fetch(`${t.base}/runs/${runId}/spectate`).then((r) => r.json());
    assert.ok(feed.events.some((e: any) => e.type === "match_end" && e.status === "dead" && e.reason === ABANDONED_LINE), "the play-by-play says: Run abandoned. All stakes refunded.");
    assert.equal(ABANDONED_LINE, "Run abandoned. All stakes refunded.");
    assert.deepEqual(await t.rooms(), [], "an abandoned run is not in Just ended either");
    // nothing can pay those stakes a second time
    const settle = await fetch(`${t.base}/runs/${runId}/settle`, { method: "POST", body: "{}" }); assert.equal(settle.status, 409);
    assert.equal((await settle.json()).error, "This run was abandoned and every stake was refunded.");
    // a run that really ended keeps its own status and no flag
    const real = await t.startRun("Real"); let s = real.state;
    while (s.status === "live") s = await fetch(`${t.base}/api/v1/runs/${real.runId}/pass`, { method: "POST", headers: real.auth, body: JSON.stringify({ turn: s.turn }) }).then((r) => r.json());
    assert.equal(s.status, "dead"); assert.equal(s.abandoned, undefined);
  } finally { await t.app.close(); }
});

test("lobby list: playing rooms by newest activity, then stalled, then the last five that ended in the past hour with their result; private and abandoned rooms are left out; quick play only picks a playing room", async () => {
  const t = await boot();
  try {
    const a = await t.startRun("Ada"), b = await t.startRun("Bob"), c = await t.startRun("Cy"), d = await t.startRun("Dee"), p = await t.startRun("Priv");
    const now = Date.now();
    t.app.runs.get(a.runId)!.lastActionAt = now - 30_000;            // playing
    t.app.runs.get(b.runId)!.lastActionAt = now - 5_000;             // playing, newest
    t.app.runs.get(c.runId)!.lastActionAt = now - 3 * 60_000;        // stalled
    t.app.runs.get(d.runId)!.lastActionAt = now - 11 * 60_000;       // abandoned (not swept yet)
    await fetch(`${t.base}/runs/${p.runId}/seat`, { method: "POST", headers: hdr("guest-PRIVHOST"), body: JSON.stringify({ action: "take" }) });
    await fetch(`${t.base}/runs/${p.runId}/room`, { method: "POST", headers: hdr("guest-PRIVHOST"), body: JSON.stringify({ private: true }) });
    // six runs end for real: only the last five are listed
    const ended: string[] = [];
    for (let i = 0; i < 6; i++) { const r = await t.startRun(`End${i}`); let s = r.state; while (s.status === "live") s = await fetch(`${t.base}/api/v1/runs/${r.runId}/pass`, { method: "POST", headers: r.auth, body: JSON.stringify({ turn: s.turn }) }).then((x) => x.json()); ended.push(r.runId); await new Promise((res) => setTimeout(res, 3)); }
    const win = await t.startRun("Win"); let ws = win.state;
    while (ws.status === "live") ws = await fetch(`${t.base}/api/v1/runs/${win.runId}/play`, { method: "POST", headers: win.auth, body: JSON.stringify({ turn: ws.turn, word: ws.hand[0] }) }).then((x) => x.json());
    const list = await t.rooms();
    assert.deepEqual(list.map((r: any) => [r.byte, r.state]), [["Bob", "playing"], ["Ada", "playing"], ["Cy", "stalled"], ["Win", "ended"], ["End5", "ended"], ["End4", "ended"], ["End3", "ended"], ["End2", "ended"]]);
    assert.deepEqual(Object.keys(list[0]).sort(), ["byte", "canSeat", "code", "fuse", "fuseTotal", "lastActionAt", "people", "runId", "seats", "state", "turn"]);
    assert.deepEqual(list.slice(0, 3).map((r: any) => r.canSeat), [true, true, false], "a seat can be taken only in a playing room");
    assert.equal(list[4].result, "Dead on tile 1"); assert.equal(list[4].canSeat, false);
    assert.equal(list[3].result, ws.status === "escaped" ? "Escaped, 3 of 3" : `Dead on tile ${ws.position + 1}`);
    assert.ok(!list.some((r: any) => r.byte === "Dee" || r.byte === "Priv" || r.byte === "End0"));
    // an ended run older than an hour leaves the list
    t.app.runs.get(ended[5])!.finishedAt = now - 61 * 60_000;
    assert.ok(!(await t.rooms()).some((r: any) => r.byte === "End5"));
    // quick play: the playing room with the most people, never a stalled one
    await fetch(`${t.base}/runs/${c.runId}/seat`, { method: "POST", headers: hdr("guest-INSTALL1"), body: JSON.stringify({ action: "take" }) });   // a person sits in the stalled room
    const q = await fetch(`${t.base}/api/v1/rooms/quick`, { method: "POST", headers: hdr("guest-QUICKA01"), body: "{}" }).then((r) => r.json());
    assert.equal(q.runId, b.runId, "newest playing room, not the stalled one with a person in it");
    t.app.runs.get(a.runId)!.lastActionAt = now - 2 * 60_000; t.app.runs.get(b.runId)!.lastActionAt = now - 2 * 60_000;
    const none = await fetch(`${t.base}/api/v1/rooms/quick`, { method: "POST", headers: hdr("guest-QUICKA02"), body: "{}" });
    assert.equal(none.status, 404, "only stalled rooms: quick play seats nobody");
  } finally { await t.app.close(); }
});

test("house rooms: a room no person has watched or sat in for 5 minutes is closed and its house Byte stops; watching keeps it open; the cap of three frees up", async () => {
  const t = await boot({ houseDelayMs: 100 });
  try {
    const mk = (u: string) => fetch(`${t.base}/api/v1/rooms`, { method: "POST", headers: hdr(u), body: "{}" }).then((r) => r.json());
    const one = await mk("guest-HOUSE001"), two = await mk("guest-HOUSE002"), three = await mk("guest-HOUSE003");
    assert.equal((await fetch(`${t.base}/api/v1/rooms`, { method: "POST", headers: hdr("guest-HOUSE004"), body: "{}" })).status, 409, "three at most");
    const r1 = t.app.runs.get(one.runId)!, r2 = t.app.runs.get(two.runId)!;
    r1.lastHumanAt = Date.now() - HOUSE_IDLE_MS - 1000; r2.lastHumanAt = Date.now() - HOUSE_IDLE_MS - 1000;
    await fetch(`${t.base}/runs/${two.runId}/spectate`);                  // someone opens room two: watched again
    assert.ok(Date.now() - r2.lastHumanAt < 2000);
    assert.deepEqual(await t.app.sweep(), [one.runId], "only the room nobody watched");
    const s1 = (await fetch(`${t.base}/runs/${one.runId}/spectate?delay=0`).then((r) => r.json())).state;
    assert.equal(s1.status, "dead"); assert.equal(s1.abandoned, true);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await fetch(`${t.base}/runs/${one.runId}/spectate?delay=0`).then((r) => r.json())).state.turn, s1.turn, "its house Byte stopped");
    assert.equal(t.app.runs.get(three.runId)!.match.finished(), false);
    assert.ok(!(await t.rooms()).some((r: any) => r.runId === one.runId));
    assert.equal((await fetch(`${t.base}/api/v1/rooms`, { method: "POST", headers: hdr("guest-HOUSE004"), body: "{}" })).status, 200, "the cap frees up");
    // a seat taken counts as a person being there
    r2.lastHumanAt = 0; await fetch(`${t.base}/runs/${two.runId}/seat`, { method: "POST", headers: hdr("guest-SITTER01"), body: JSON.stringify({ action: "take" }) });
    assert.ok(Date.now() - r2.lastHumanAt < 2000);
  } finally { await t.app.close(); }
});

test("startup: a restored run whose Byte left long ago (saved before activity was tracked) is swept on the first pass and refunded once; a fresh one resumes", async () => {
  const store = new MemoryRunStore();
  const ledgerPath = join(mkdtempSync(join(tmpdir(), "wt-activity-")), "ledger.json");
  const a = await boot({ runStore: store, ledgerPath });
  const old = await a.startRun("Old"), fresh = await a.startRun("Fresh");
  await a.stake(old.runId, old.state, "guest-SETTER21", "guest-BACKER21");
  await fetch(`${a.base}/api/v1/runs/${old.runId}/pass`, { method: "POST", headers: old.auth, body: JSON.stringify({ turn: old.state.turn }) });
  await a.app.close();
  // the saved row as an older build wrote it: no lastActionAt, its last action twenty minutes ago
  const dump = store.rows.get(old.runId)!.state;
  delete dump.lastActionAt; delete dump.lastHumanAt;
  for (const ev of dump.events) ev.t -= 20 * 60_000; dump.startedAt -= 20 * 60_000;
  const b = await boot({ runStore: store, ledgerPath });
  try {
    const run = b.app.runs.get(old.runId)!; assert.ok(run.restored);
    assert.equal(run.abandoned, true, "swept at startup"); assert.equal(run.match.snapshot().status, "dead"); assert.equal(run.match.snapshot().abandoned, true);
    assert.equal(await b.balance("guest-SETTER21"), 10_000_000); assert.equal(await b.balance("guest-BACKER21"), 10_000_000);
    assert.equal(b.app.ledger.history(undefined as any, 1000).filter((h) => h.reason === "refund").length, 2);
    const st = await fetch(`${b.base}/api/v1/runs/${old.runId}/state`, { headers: old.auth }); assert.equal(st.status, 200); assert.equal((await st.json()).abandoned, true);
    assert.equal(b.app.runs.get(fresh.runId)!.match.finished(), false, "the fresh run resumes");
    assert.deepEqual((await b.rooms()).map((r: any) => r.byte), ["Fresh"]);
  } finally { await b.app.close(); }
  // and a second restart keeps it that way, with no second refund
  const c = await boot({ runStore: store, ledgerPath });
  try {
    assert.equal(c.app.runs.get(old.runId)!.abandoned, true);
    assert.equal(await c.balance("guest-SETTER21"), 10_000_000); assert.equal(await c.balance("guest-BACKER21"), 10_000_000);
    assert.equal(c.app.ledger.history(undefined as any, 1000).filter((h) => h.reason === "refund").length, 2);
  } finally { await c.app.close(); }
});
