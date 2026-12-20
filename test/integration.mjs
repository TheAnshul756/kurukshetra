// End-to-end multiplayer tests. Each player runs in its OWN browser context
// (fully isolated storage), so this mirrors real separate devices. Drives the
// client through its __av hook (localhost only) and asserts real server state.
//
// Run: node test/integration.mjs   (expects a server at $BASE, default :3131)
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:3131';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
function ok(cond, label) {
  if (cond) { pass++; console.log('  ✓', label); }
  else { fail++; console.error('  ✗ FAIL:', label); }
}
function section(t) { console.log('\n' + t); }

const browser = await chromium.launch({ channel: 'chrome' });

// One isolated context per player.
async function newPlayer() {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(BASE);
  await page.waitForFunction(() => window.__av && window.__av.S.connected, null, { timeout: 8000 });
  return { ctx, page };
}
const st = (p) => p.page.evaluate(() => window.__av.S.state);
const sess = (p) => p.page.evaluate(() => window.__av.S.session);
const screen = (p) => p.page.evaluate(() => window.__av.S.screen);
const act = (p, type, payload = {}) => p.page.evaluate(([t, pl]) => window.__av.send(t, pl), [type, payload]);
async function waitFor(p, pred, ms = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const s = await st(p); if (pred(s)) return s; await sleep(100); }
  return await st(p);
}
const countPlayers = async (p) => { const s = await st(p); return s ? s.players.length : 0; };

async function createRoom(p, name, mode = 'classic') {
  await act(p, 'createRoom', { name, mode });
  await waitFor(p, (s) => s && s.phase === 'lobby');
  return (await st(p)).code;
}
async function joinRoom(p, name, code) {
  await act(p, 'joinRoom', { name, code });
  await waitFor(p, (s) => s && s.code === code);
}

try {
  // ---------------------------------------------------------------------
  section('Scenario 1: two players in a room SEE EACH OTHER (reported bug)');
  {
    const host = await newPlayer();
    const code = await createRoom(host, 'Host');
    const guest = await newPlayer();
    await joinRoom(guest, 'Guest', code);
    await sleep(300);
    ok((await countPlayers(host)) === 2, 'host sees 2 players');
    ok((await countPlayers(guest)) === 2, 'guest sees 2 players');
    const hid = (await st(host)).you.id, gid = (await st(guest)).you.id;
    ok(hid !== gid, 'the two are distinct players');
    await host.ctx.close(); await guest.ctx.close();
  }

  // ---------------------------------------------------------------------
  section('Scenario 2: refresh keeps you in the room for everyone (reported bug)');
  {
    const a = await newPlayer();
    const code = await createRoom(a, 'Alice');
    const b = await newPlayer();
    await joinRoom(b, 'Bob', code);
    await sleep(300);
    ok((await countPlayers(a)) === 2, 'before refresh: 2 players');

    // Bob refreshes.
    await b.page.reload();
    await b.page.waitForFunction(() => window.__av && window.__av.S.connected);
    await sleep(900);

    ok((await countPlayers(a)) === 2, "after Bob refresh: Alice still sees 2");
    ok((await countPlayers(b)) === 2, 'after refresh: Bob still sees 2');
    ok((await screen(b)) === 'game', 'Bob is still in the game (not kicked to landing)');
    const bobView = await st(b);
    ok(bobView.players.some((x) => x.name === 'Alice' && x.connected), 'Bob still sees Alice online');

    // Rapid double refresh (reconnect-race stress).
    await b.page.reload(); await sleep(150); await b.page.reload();
    await b.page.waitForFunction(() => window.__av && window.__av.S.connected);
    await sleep(900);
    ok((await countPlayers(a)) === 2, 'after rapid double refresh: Alice still sees 2');
    await a.ctx.close(); await b.ctx.close();
  }

  // ---------------------------------------------------------------------
  section('Scenario 3: Leave room in lobby');
  {
    const a = await newPlayer(); const code = await createRoom(a, 'A');
    const b = await newPlayer(); await joinRoom(b, 'B', code);
    const c = await newPlayer(); await joinRoom(c, 'C', code);
    await sleep(300);
    ok((await countPlayers(a)) === 3, 'three in lobby');

    // C leaves via the client helper (window.__av exposes send; call leave).
    await act(c, 'leave');
    await sleep(600);
    ok((await screen(c)) === 'landing', 'leaver returns to landing');
    ok((await sess(c)) === null, 'leaver session cleared');
    ok((await countPlayers(a)) === 2, 'others now see 2');
    await a.ctx.close(); await b.ctx.close(); await c.ctx.close();
  }

  // ---------------------------------------------------------------------
  section('Scenario 4: host leaves → host migrates to a connected player');
  {
    const a = await newPlayer(); const code = await createRoom(a, 'Host');
    const b = await newPlayer(); await joinRoom(b, 'B', code);
    const c = await newPlayer(); await joinRoom(c, 'C', code);
    await sleep(300);
    ok((await st(b)).you.isHost === false, 'B is not host initially');

    await act(a, 'leave'); // host leaves
    await sleep(600);
    const bView = await st(b), cView = await st(c);
    const hosts = bView.players.filter((p) => p.isHost);
    ok(hosts.length === 1, 'exactly one host after migration');
    ok(hosts[0].connected, 'new host is a connected player');
    ok((await countPlayers(b)) === 2, 'room down to 2 after host left');

    // New host can start the game once enough players — add 3 more then start.
    const extra = [];
    for (const n of ['D', 'E', 'F']) { const p = await newPlayer(); await joinRoom(p, n, code); extra.push(p); }
    await sleep(300);
    // find current host among b/c/extra
    const all = [b, c, ...extra];
    let hostP = null;
    for (const p of all) { if ((await st(p)).you.isHost) hostP = p; }
    ok(!!hostP, 'a connected host exists among remaining players');
    await act(hostP, 'startGame');
    const s = await waitFor(b, (x) => x && x.phase === 'roleReveal');
    ok(s.phase === 'roleReveal', 'migrated host can start the game');
    for (const p of all) await p.ctx.close();
    await a.ctx.close();
  }

  // ---------------------------------------------------------------------
  section('Scenario 5: full 5-player game to completion');
  {
    const players = [];
    const host = await newPlayer(); const code = await createRoom(host, 'P1'); players.push(host);
    for (const n of ['P2', 'P3', 'P4', 'P5']) { const p = await newPlayer(); await joinRoom(p, n, code); players.push(p); }
    await sleep(300);
    ok((await countPlayers(host)) === 5, 'all 5 in lobby');

    await act(host, 'startGame');
    for (const p of players) await waitFor(p, (s) => s && s.phase === 'roleReveal');

    // Every player has a distinct, consistent private role; no cross-leak.
    let merlinCount = 0, evilCount = 0;
    for (const p of players) {
      const s = await st(p);
      ok(!!s.yourRole, `${s.you.name} has a private role`);
      ok(s.players.every((x) => x.role === undefined), `${s.you.name} cannot see others' roles`);
      if (s.yourRole.role === 'MERLIN') merlinCount++;
      if (s.yourRole.isEvil) evilCount++;
    }
    ok(merlinCount === 1, 'exactly one Merlin');
    ok(evilCount === 2, 'exactly two evil (5p)');

    for (const p of players) await act(p, 'ready');
    await sleep(200);
    await act(host, 'startQuests');
    await waitFor(host, (s) => s && s.phase === 'teamBuilding');

    const leaderOf = async () => { for (const p of players) { const s = await st(p); if (s.round.leaderId === s.you.id) return p; } return players[0]; };
    const approveAll = async () => { for (const p of players) await act(p, 'vote', { vote: 'approve' }); };
    const playAllSuccess = async () => { for (const p of players) { const s = await st(p); if (s.phase === 'questPlay' && s.questPlay.onTeam) await act(p, 'playCard', { card: 'success' }); } };

    // Drive 3 successful quests → assassin → wrong guess → Good win.
    for (let q = 0; q < 3; q++) {
      await waitFor(host, (s) => s && s.phase === 'teamBuilding');
      const lp = await leaderOf();
      const s = await st(lp);
      await act(lp, 'proposeTeam', { members: s.players.slice(0, s.round.teamSize).map((x) => x.id) });
      await waitFor(host, (x) => x && x.phase === 'voting');
      await approveAll();
      await waitFor(host, (x) => x && (x.phase === 'voteReveal' || x.phase === 'questPlay'));
      if ((await st(host)).phase === 'voteReveal') { await act(host, 'skipReveal'); }
      await waitFor(host, (x) => x && x.phase === 'questPlay');
      await playAllSuccess();
      await waitFor(host, (x) => x && (x.phase === 'questReveal' || x.phase === 'assassin'));
      if ((await st(host)).phase === 'questReveal') await act(host, 'skipReveal');
      await sleep(150);
    }
    const sAss = await waitFor(host, (s) => s && (s.phase === 'assassin' || s.phase === 'gameOver'), 6000);
    ok(sAss.phase === 'assassin', 'reached assassin phase after 3 successes');

    // Assassin guesses someone who is not Merlin.
    let assassinP = null, merlinId = null;
    for (const p of players) { const s = await st(p); if (s.assassin?.youAreAssassin) assassinP = p; if (s.yourRole.role === 'MERLIN') merlinId = s.you.id; }
    const cands = (await st(assassinP)).assassin.candidates;
    const wrong = cands.find((c) => c.id !== merlinId) || cands[0];
    await act(assassinP, 'assassinGuess', { targetId: wrong.id });
    const over = await waitFor(host, (s) => s && s.phase === 'gameOver');
    ok(over.phase === 'gameOver', 'game reached game over');
    ok(over.gameOver.winner === 'good', 'wrong assassin guess → Good win');
    ok(over.gameOver.roles.length === 5, 'all roles revealed at end');

    // Rematch returns everyone to lobby with same players.
    await act(host, 'rematch');
    const lob = await waitFor(host, (s) => s && s.phase === 'lobby');
    ok(lob.phase === 'lobby' && lob.players.length === 5, 'rematch → lobby, same 5 players');
    for (const p of players) await p.ctx.close();
  }

  // ---------------------------------------------------------------------
  section('Scenario 6: refresh MID-GAME keeps role and seat');
  {
    const players = [];
    const host = await newPlayer(); const code = await createRoom(host, 'H'); players.push(host);
    for (const n of ['G2', 'G3', 'G4', 'G5']) { const p = await newPlayer(); await joinRoom(p, n, code); players.push(p); }
    await sleep(200);
    await act(host, 'startGame');
    for (const p of players) await waitFor(p, (s) => s && s.phase === 'roleReveal');

    const before = (await st(players[1])).yourRole.role;
    await players[1].page.reload();
    await players[1].page.waitForFunction(() => window.__av && window.__av.S.connected);
    await sleep(900);
    const after = await st(players[1]);
    ok(after && after.yourRole && after.yourRole.role === before, 'role preserved across mid-game refresh');
    ok((await countPlayers(host)) === 5, 'host still sees all 5 after a mid-game refresh');
    ok(after.players.find((x) => x.isYou).connected, 'refreshed player shows as connected');
    for (const p of players) await p.ctx.close();
  }

  // ---------------------------------------------------------------------
  section('Scenario 7: reconnect after full tab close (reopen same browser)');
  {
    const a = await newPlayer(); const code = await createRoom(a, 'A');
    const b = await newPlayer(); await joinRoom(b, 'B', code);
    await sleep(200);
    // Start a game so the seat is kept on disconnect.
    const c = await newPlayer(); await joinRoom(c, 'C', code);
    const d = await newPlayer(); await joinRoom(d, 'D', code);
    const e = await newPlayer(); await joinRoom(e, 'E', code);
    await sleep(200);
    await act(a, 'startGame');
    await waitFor(a, (s) => s && s.phase === 'roleReveal');
    const bRole = (await st(b)).yourRole.role;

    // Close B's page (tab close), then reopen a new page in the SAME context.
    await b.page.close();
    await sleep(500);
    const page2 = await b.ctx.newPage();
    await page2.goto(BASE);
    await page2.waitForFunction(() => window.__av && window.__av.S.connected);
    b.page = page2;
    await sleep(900);
    const bAfter = await st(b);
    ok(bAfter && bAfter.yourRole && bAfter.yourRole.role === bRole, 'B reconnects to same role after tab close/reopen');
    ok((await countPlayers(a)) === 5, 'A still sees all 5 after B reconnects');
    for (const p of [a, b, c, d, e]) await p.ctx.close();
  }

  // ---------------------------------------------------------------------
  section('Scenario 8: joining a non-existent room errors cleanly');
  {
    const x = await newPlayer();
    await act(x, 'joinRoom', { name: 'X', code: 'ZZZZ' });
    await sleep(400);
    ok((await screen(x)) !== 'game', 'no room → not dropped into a game');
    ok((await st(x)) === null, 'no stale state');
    await x.ctx.close();
  }

  // ---------------------------------------------------------------------
  section('Scenario 9: cannot join a game already in progress');
  {
    const players = [];
    const host = await newPlayer(); const code = await createRoom(host, 'H'); players.push(host);
    for (const n of ['J2', 'J3', 'J4', 'J5']) { const p = await newPlayer(); await joinRoom(p, n, code); players.push(p); }
    await act(host, 'startGame');
    await waitFor(host, (s) => s && s.phase === 'roleReveal');
    const late = await newPlayer();
    await act(late, 'joinRoom', { name: 'Late', code });
    await sleep(400);
    ok((await screen(late)) !== 'game', 'late joiner is rejected (game started)');
    for (const p of players) await p.ctx.close();
    await late.ctx.close();
  }

} catch (e) {
  console.error('\nTEST CRASHED:', e);
  fail++;
} finally {
  await browser.close();
}

console.log(`\n${pass} passed, ${fail} failed.`);
if (fail) { console.error('\nSOME SCENARIOS FAILED\n'); process.exit(1); }
else console.log('\nAll scenarios passed ✓\n');
