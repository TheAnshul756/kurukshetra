// Drives a real 5-player game through the live server and captures screenshots
// of each screen at phone size. Uses the page's __av hook to act as each player.
import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = process.env.OUT || '/private/tmp/claude-501/s/407036246667/scratchpad/avalon-shots';
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'http://localhost:3000';
const NAMES = ['Arya', 'Bhima', 'Chandra', 'Devi', 'Esha'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const browser = await chromium.launch({ channel: 'chrome' });
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });

  const pages = [];
  for (let i = 0; i < 5; i++) {
    const p = await ctx.newPage();
    await p.goto(BASE);
    await p.waitForFunction(() => window.__av && window.__av.S.connected, null, { timeout: 8000 });
    pages.push(p);
  }

  const st = (p) => p.evaluate(() => window.__av.S.state);
  const me = (p) => p.evaluate(() => window.__av.S.state && window.__av.S.state.you);
  const act = (p, type, payload = {}) => p.evaluate(([t, pl]) => window.__av.send(t, pl), [type, payload]);
  const phase = async (p) => (await st(p))?.phase;
  const shot = async (p, name) => { await sleep(350); await p.screenshot({ path: `${OUT}/${name}.png` }); console.log('  📸', name); };
  const waitPhase = async (ph) => { for (let i = 0; i < 40; i++) { if (await phase(pages[0]) === ph) return; await sleep(150); } };

  // 1) Landing (classic)
  await shot(pages[0], '01-landing-classic');

  // How-to (Mahabharat) on a spare page view
  await pages[1].evaluate(() => { window.__av.S.pendingMode = 'mahabharat'; window.__av.S.screen = 'howto'; window.__av.render(); });
  await shot(pages[1], '02-howto-mahabharat');
  await pages[1].evaluate(() => { window.__av.S.screen = 'landing'; window.__av.S.pendingMode = 'classic'; window.__av.render(); });

  // 2) Create + join a classic room
  await act(pages[0], 'createRoom', { name: NAMES[0], mode: 'classic' });
  await waitPhase('lobby');
  const code = (await st(pages[0])).code;
  for (let i = 1; i < 5; i++) await act(pages[i], 'joinRoom', { name: NAMES[i], code });
  await sleep(500);

  // Reorder a bit via host to show it's interactive, then screenshot lobby
  await shot(pages[0], '03-lobby-host');
  await shot(pages[1], '04-lobby-guest');

  // Switch to custom setup to screenshot the editor
  await act(pages[0], 'setUseRecommended', { flag: false });
  await sleep(300);
  await act(pages[0], 'setCustom', { custom: { percival: true, morgana: true, mordred: true, oberon: false, minions: 0 } });
  await sleep(300);
  await shot(pages[0], '05-lobby-custom-setup');
  await act(pages[0], 'setUseRecommended', { flag: true });
  await sleep(300);

  // 3) Start game → role reveal
  await act(pages[0], 'startGame');
  await waitPhase('roleReveal');
  await sleep(300);

  // Find an evil player with teammates, and Merlin, for role screenshots.
  let evilPage = null, merlinPage = null, loyalPage = null;
  for (const p of pages) {
    const s = await st(p);
    const r = s.yourRole;
    if (r.role === 'MERLIN') merlinPage = p;
    else if (r.isEvil && r.sees.length > 0 && !evilPage) evilPage = p;
    else if (r.role === 'LOYAL' && !loyalPage) loyalPage = p;
  }
  // Reveal the hold-card visually for the screenshot.
  const revealShot = async (p, name) => {
    if (!p) return;
    await p.evaluate(() => { const c = document.querySelector('.hold-card'); if (c) c.classList.add('revealed'); });
    await shot(p, name);
  };
  await revealShot(evilPage || pages[0], '06-role-evil');
  await revealShot(merlinPage || pages[1], '07-role-merlin');
  await revealShot(loyalPage || pages[2], '08-role-loyal');

  // Everyone marks ready → start quests
  for (const p of pages) await act(p, 'ready');
  await sleep(300);
  await act(pages[0], 'startQuests');
  await waitPhase('teamBuilding');
  await sleep(300);

  const leaderPage = async () => {
    for (const p of pages) { const s = await st(p); if (s.round.leaderId === s.you.id) return p; }
    return pages[0];
  };
  const nonLeaderPage = async () => {
    for (const p of pages) { const s = await st(p); if (s.round.leaderId !== s.you.id) return p; }
    return pages[1];
  };

  // --- Quest 1: show final-vote warning by rejecting 4 times ---
  const proposeAsLeader = async () => {
    const lp = await leaderPage();
    const s = await st(lp);
    const need = s.round.teamSize;
    const members = s.players.slice(0, need).map((x) => x.id);
    await act(lp, 'proposeTeam', { members });
    return lp;
  };
  const voteAll = async (vote) => { for (const p of pages) await act(p, 'vote', { vote }); };

  // Team building screenshot (leader view)
  const lp0 = await leaderPage();
  // open the picker with 2 selected to show selection state
  await lp0.evaluate(() => {
    const s = window.__av.S; const need = s.state.round.teamSize;
    s.teamPick = new Set(s.state.players.slice(0, need).map((x) => x.id));
    window.__av.render();
  });
  await shot(lp0, '09-team-building');

  // Reject 4 times to reach the final vote
  for (let i = 0; i < 4; i++) {
    await proposeAsLeader();
    await waitPhase('voting');
    await voteAll('reject');
    // voteReveal then back to building
    await sleep(400);
    await waitPhase('teamBuilding');
  }
  // Now rejectionCount should be 4 → final vote warning on next proposal
  const lpFinal = await proposeAsLeader();
  await waitPhase('voting');
  const voter = await nonLeaderPage();
  await shot(voter, '10-final-vote-warning');

  // Approve this one to continue (resets tracker)
  await voteAll('approve');
  await sleep(400);
  await waitPhase('voteReveal');
  await shot(pages[0], '11-vote-reveal');

  // Skip reveal (host) → quest play
  await act(pages[0], 'skipReveal');
  await waitPhase('questPlay');
  await sleep(300);

  // Quest play (team member) + HUD (spectator)
  let teamMember = null, spectator = null;
  for (const p of pages) { const s = await st(p); if (s.questPlay.onTeam && !teamMember) teamMember = p; else if (!s.questPlay.onTeam && !spectator) spectator = p; }
  await shot(teamMember || pages[0], '12-quest-play');
  await shot(spectator || pages[1], '13-hud-spectator');

  // Everyone on team plays success
  const playTeamSuccess = async () => {
    for (const p of pages) { const s = await st(p); if (s.phase === 'questPlay' && s.questPlay.onTeam) await act(p, 'playCard', { card: 'success' }); }
  };
  await playTeamSuccess();
  await waitPhase('questReveal');
  await shot(pages[0], '14-quest-reveal');
  await act(pages[0], 'skipReveal');

  // Drive quests 2 and 3 to success → assassin phase
  for (let q = 0; q < 2; q++) {
    await waitPhase('teamBuilding');
    await proposeAsLeader();
    await waitPhase('voting');
    await voteAll('approve');
    await sleep(300);
    await waitPhase('voteReveal');
    await act(pages[0], 'skipReveal');
    await waitPhase('questPlay');
    await playTeamSuccess();
    await waitPhase('questReveal');
    await act(pages[0], 'skipReveal');
  }

  await waitPhase('assassin');
  await sleep(300);
  // Assassin page
  let assassinPage = null;
  for (const p of pages) { const s = await st(p); if (s.assassin.youAreAssassin) assassinPage = p; }
  await shot(assassinPage || pages[0], '15-assassin');

  // Assassin guesses a NON-merlin good player → good wins
  const gs = await st(assassinPage);
  // find merlin id via gameOver later; for a wrong guess pick first candidate that isn't merlin — we don't know merlin here,
  // so pick a candidate and accept whatever outcome; to force good win, we need non-merlin.
  // We can read merlin by asking each page's own role.
  let merlinId = null;
  for (const p of pages) { const s = await st(p); if (s.yourRole.role === 'MERLIN') merlinId = s.you.id; }
  const wrong = gs.assassin.candidates.find((c) => c.id !== merlinId) || gs.assassin.candidates[0];
  await assassinPage.evaluate((tid) => window.__av.send('assassinGuess', { targetId: tid }), wrong.id);
  await waitPhase('gameOver');
  await sleep(400);
  await shot(pages[0], '16-game-over');

  // Mahabharat theming: a fresh lobby
  const mp = await ctx.newPage();
  await mp.goto(BASE);
  await mp.waitForFunction(() => window.__av && window.__av.S.connected);
  await mp.evaluate((names) => window.__av.send('createRoom', { name: names[0], mode: 'mahabharat' }), NAMES);
  await sleep(400);
  const mcode = (await mp.evaluate(() => window.__av.S.state.code));
  const mjoin = [];
  for (let i = 1; i < 6; i++) { const q = await ctx.newPage(); await q.goto(BASE); await q.waitForFunction(() => window.__av && window.__av.S.connected); await q.evaluate(([c, n]) => window.__av.send('joinRoom', { name: n, code: c }), [mcode, NAMES[i-1] + 'ji']); mjoin.push(q); }
  await sleep(600);
  await shot(mp, '17-lobby-mahabharat');

  await browser.close();
  console.log('\nScreenshots in', OUT);
}

main().catch((e) => { console.error(e); process.exit(1); });
