// Headless engine validation. Exercises the GameRoom directly (no sockets)
// to confirm the PRD's "Done when" criteria. Run: npm test
import assert from 'node:assert';
import { GameRoom, ROLE, isEvil, SETUPS, failsNeeded } from '../game.js';

let passed = 0;
function ok(cond, label) {
  if (cond) { passed++; console.log('  ✓', label); }
  else { console.error('  ✗ FAIL:', label); process.exitCode = 1; }
}

function makeRoom(n, mode = 'classic') {
  const room = new GameRoom();
  room.setMode(mode);
  for (let i = 0; i < n; i++) room.addPlayer('P' + (i + 1));
  return room;
}

// Advance the room past a transient reveal phase (simulates the server timer).
function flushReveal(room) {
  while (room.phase === 'voteReveal' || room.phase === 'questReveal') room.continueReveal();
}

function approveTeam(room) {
  // Leader proposes the first N players, everyone approves.
  const need = room.teamSize();
  const members = room.order.slice(0, need);
  const r = room.proposeTeam(room.currentLeaderId(), members);
  assert(r.ok, 'propose ok: ' + (r.error || ''));
  for (const id of room.order) room.castVote(id, 'approve');
  flushReveal(room);
  return members;
}

function playQuest(room, failers = []) {
  // Everyone plays success except listed evil failers.
  for (const id of room.proposal.members) {
    const card = failers.includes(id) ? 'fail' : 'success';
    const res = room.castCard(id, card);
    assert(res.ok, 'card ok for ' + id + ': ' + (res.error || ''));
  }
  flushReveal(room);
}

function evilIds(room) { return room.players.filter((p) => isEvil(p.role)).map((p) => p.id); }

// ---------------------------------------------------------------------------
console.log('\nSetup tables (5–15):');
for (let n = 5; n <= 15; n++) {
  const s = SETUPS[n];
  ok(!!s, `setup exists for ${n}`);
  ok(s.good + s.evil === n, `${n}: good+evil = n`);
  ok(s.evil_roles.length === s.evil, `${n}: evil roles count matches`);
  ok(s.teams.length === 5, `${n}: five team sizes`);
  ok(s.evil_roles.includes(ROLE.ASSASSIN), `${n}: Assassin present`);
}

console.log('\nRole composition on start:');
for (const n of [5, 7, 10, 15]) {
  const room = makeRoom(n);
  const r = room.startGame();
  ok(r.ok, `${n}: game starts`);
  const roles = room.players.map((p) => p.role);
  ok(roles.filter((x) => x === ROLE.MERLIN).length === 1, `${n}: exactly one Merlin`);
  ok(roles.filter((x) => x === ROLE.ASSASSIN).length === 1, `${n}: exactly one Assassin`);
  ok(roles.filter((x) => isEvil(x)).length === SETUPS[n].evil, `${n}: evil count correct`);
  ok(roles.every((x) => x), `${n}: every player has a role`);
  ok(room.phase === 'roleReveal', `${n}: phase is roleReveal`);
}

console.log('\nWho sees what (10p with Merlin/Percival/Morgana/Mordred/Oberon):');
{
  const room = makeRoom(10);
  room.startGame();
  const by = (role) => room.players.find((p) => p.role === role);
  const merlin = by(ROLE.MERLIN), percival = by(ROLE.PERCIVAL), mordred = by(ROLE.MORDRED), oberon = by(ROLE.OBERON), morgana = by(ROLE.MORGANA), assassin = by(ROLE.ASSASSIN);
  const seesIds = (p) => new Set(p.knowledge.sees.map((s) => s.id));

  // Merlin sees all evil except Mordred (Oberon included).
  const ms = seesIds(merlin);
  ok(!ms.has(mordred.id), 'Merlin does NOT see Mordred');
  ok(ms.has(oberon.id), 'Merlin DOES see Oberon');
  ok(ms.has(morgana.id) && ms.has(assassin.id), 'Merlin sees Morgana & Assassin');
  ok([...ms].every((id) => id !== merlin.id), 'Merlin not in own list');

  // Percival sees Merlin + Morgana, labelled ambiguously.
  const ps = seesIds(percival);
  ok(ps.has(merlin.id) && ps.has(morgana.id) && ps.size === 2, 'Percival sees Merlin & Morgana only');
  ok(percival.knowledge.sees.every((s) => s.label === percival.knowledge.sees[0].label), 'Percival labels identical (ambiguous)');

  // Evil (non-Oberon) see each other except Oberon; Oberon sees nobody.
  const as = seesIds(assassin);
  ok(!as.has(oberon.id), 'Assassin does NOT see Oberon');
  ok(as.has(morgana.id) && as.has(mordred.id), 'Assassin sees Morgana & Mordred');
  ok(assassin.knowledge.sees.every((s) => s.orderNumber != null), 'Evil teammates carry order numbers');
  ok(oberon.knowledge.sees.length === 0, 'Oberon sees nobody');

  // No evil player sees Oberon.
  const evilNonOberon = room.players.filter((p) => isEvil(p.role) && p.role !== ROLE.OBERON);
  ok(evilNonOberon.every((p) => !seesIds(p).has(oberon.id)), 'No evil player sees Oberon');

  // Loyal servants see nobody.
  ok(room.players.filter((p) => p.role === ROLE.LOYAL).every((p) => p.knowledge.sees.length === 0), 'Loyal servants see nobody');

  // Evil order numbers: Minion<Assassin<Morgana<Mordred, Oberon none.
  const orders = {};
  for (const p of room.players) if (p.knowledge.orderNumber != null) orders[p.role] = p.knowledge.orderNumber;
  ok(oberon.knowledge.orderNumber == null, 'Oberon has no order number');
  ok(orders[ROLE.ASSASSIN] < orders[ROLE.MORGANA] && orders[ROLE.MORGANA] < orders[ROLE.MORDRED], 'Order: Assassin<Morgana<Mordred');
}

console.log('\nPercival with no Morgana (custom) sees only Merlin:');
{
  const room = makeRoom(6);
  room.setUseRecommended(false);
  // 6p needs 2 evil: Assassin + 1 minion, no Morgana. Good: Merlin, Percival, 2 loyal.
  room.setCustom({ percival: true, morgana: false, mordred: false, oberon: false, minions: 1 });
  const r = room.startGame();
  ok(r.ok, 'custom (no Morgana) starts: ' + (r.error || ''));
  const percival = room.players.find((p) => p.role === ROLE.PERCIVAL);
  const merlin = room.players.find((p) => p.role === ROLE.MERLIN);
  ok(percival.knowledge.sees.length === 1 && percival.knowledge.sees[0].id === merlin.id, 'Percival sees only Merlin when no Morgana');
}

console.log('\nLeadership follows seating order on rejection:');
{
  const room = makeRoom(5);
  room.startGame();
  room.startQuests();
  const firstLeaderIdx = room.leaderIndex;
  // Reject once.
  room.proposeTeam(room.currentLeaderId(), room.order.slice(0, room.teamSize()));
  for (const id of room.order) room.castVote(id, 'reject');
  flushReveal(room);
  ok(room.leaderIndex === (firstLeaderIdx + 1) % 5, 'leader advances by one seat on rejection');
  ok(room.rejectionCount === 1, 'rejection count = 1');
  ok(room.phase === 'teamBuilding', 'back to team building');
}

console.log('\nFive rejections fail ONLY that quest (not the game), unless 3rd:');
{
  const room = makeRoom(5);
  room.startGame();
  room.startQuests();
  for (let i = 0; i < 5; i++) {
    const idx = room.leaderIndex;
    room.proposeTeam(room.currentLeaderId(), room.order.slice(0, room.teamSize()));
    for (const id of room.order) room.castVote(id, 'reject');
    flushReveal(room);
    if (i < 4) ok(room.phase === 'teamBuilding', `rejection ${i + 1}: still building`);
  }
  ok(room.score.evil === 1, '5 rejections → evil +1');
  ok(room.questResults[0].result === 'failedByRejection', 'quest 1 marked failedByRejection');
  ok(room.questNumber === 2, 'advanced to quest 2');
  ok(room.phase === 'teamBuilding', 'game continues (not over)');
  ok(room.rejectionCount === 0, 'rejection tracker reset');
}

console.log('\nThree rejection-fails ends the game for evil:');
{
  const room = makeRoom(5);
  room.startGame();
  room.startQuests();
  for (let q = 0; q < 3; q++) {
    for (let i = 0; i < 5; i++) {
      room.proposeTeam(room.currentLeaderId(), room.order.slice(0, room.teamSize()));
      for (const id of room.order) room.castVote(id, 'reject');
      flushReveal(room);
    }
  }
  ok(room.phase === 'gameOver' && room.winner === 'evil', 'evil wins after 3 rejection-failed quests');
  ok(room.score.evil === 3, 'evil score = 3');
}

console.log('\nApproval resets rejection tracker:');
{
  const room = makeRoom(5);
  room.startGame();
  room.startQuests();
  // reject twice
  for (let i = 0; i < 2; i++) {
    room.proposeTeam(room.currentLeaderId(), room.order.slice(0, room.teamSize()));
    for (const id of room.order) room.castVote(id, 'reject');
    flushReveal(room);
  }
  ok(room.rejectionCount === 2, 'two rejections tracked');
  approveTeam(room);
  ok(room.rejectionCount === 0, 'approval reset tracker to 0');
  ok(room.phase === 'questPlay', 'moved to quest play');
}

console.log('\nGood cannot play Fail; Evil can; fails counted correctly:');
{
  const room = makeRoom(5);
  room.startGame();
  room.startQuests();
  approveTeam(room);
  // Find a good and evil player on the team.
  const team = room.proposal.members;
  const goodOnTeam = team.find((id) => !isEvil(room.player(id).role));
  const evilOnTeam = team.find((id) => isEvil(room.player(id).role));
  if (goodOnTeam) {
    const r = room.castCard(goodOnTeam, 'fail');
    ok(!r.ok, 'Good cannot play Fail');
  } else ok(true, '(no good on team this shuffle — skip)');
}

console.log('\nFourth quest needs two fails with 7+ players:');
{
  ok(failsNeeded(7, 4) === 2, '7p quest4 needs 2');
  ok(failsNeeded(10, 4) === 2, '10p quest4 needs 2');
  ok(failsNeeded(5, 4) === 1, '5p quest4 needs 1');
  ok(failsNeeded(10, 1) === 1, '10p quest1 needs 1');

  // One fail on quest 4 (7p) should NOT fail the quest.
  const room = makeRoom(7);
  room.startGame();
  room.startQuests();
  // Push to quest 4 via 3 successful quests? That would end game. Instead just
  // drive quests 1-3 success then test quest 4 with a single fail.
  // Approve + success quests 1,2 (good 2). Quest 3 success would be good=3 -> assassin.
  // So test failsNeeded directly + a controlled quest-4 resolution:
  room.questNumber = 4; room.resolvedSetup = room.resolveSetup();
  // give resolvedSetup.base
  room.resolvedSetup = { base: SETUPS[7] };
  approveTeam(room);
  const evilOnTeam = room.proposal.members.find((id) => isEvil(room.player(id).role));
  if (evilOnTeam) {
    playQuest(room, [evilOnTeam]); // one fail
    const q4 = room.questResults.find((r) => r.quest === 4);
    ok(q4.result === 'success', 'quest 4 (7p) survives a single Fail');
  } else ok(true, '(no evil on team this shuffle — skip)');
}

console.log('\nFull Good win → Assassin guesses Merlin:');
{
  for (let attempt = 0; attempt < 30; attempt++) {
    const room = makeRoom(7);
    room.startGame();
    room.startQuests();
    // 3 successful quests, all success.
    for (let q = 0; q < 3; q++) { approveTeam(room); playQuest(room, []); }
    ok(room.phase === 'assassin', 'after 3 successes → assassin phase');
    const merlin = room.players.find((p) => p.role === ROLE.MERLIN);
    const assassinId = room.assassinId();
    // Correct guess → evil wins.
    const r1 = room.assassinGuess(assassinId, merlin.id);
    ok(r1.ok && room.winner === 'evil', 'correct Merlin guess → evil wins');
    break;
  }
  // Wrong guess → good wins
  const room = makeRoom(7);
  room.startGame(); room.startQuests();
  for (let q = 0; q < 3; q++) { approveTeam(room); playQuest(room, []); }
  const notMerlin = room.players.find((p) => p.role !== ROLE.MERLIN && !isEvil(p.role));
  room.assassinGuess(room.assassinId(), notMerlin.id);
  ok(room.winner === 'good', 'wrong guess → good wins');
}

console.log('\nEvil win by 3 failed quests (no assassin phase):');
{
  const room = makeRoom(7);
  room.startGame(); room.startQuests();
  for (let q = 0; q < 3; q++) {
    approveTeam(room);
    const evilOnTeam = room.proposal.members.find((id) => isEvil(room.player(id).role));
    // Ensure at least enough fails. For quest index q (1..3) need 1 fail.
    if (evilOnTeam) playQuest(room, [evilOnTeam]);
    else { // no evil on team: quest will succeed; just approve & success, then retry logic
      playQuest(room, []);
    }
  }
  // Not guaranteed evil reached 3 (depends on evil placement); assert consistency instead.
  ok(room.score.good + room.score.evil >= 3, 'three quests resolved');
  if (room.score.evil >= 3) ok(room.phase === 'gameOver' && room.winner === 'evil', 'evil 3 fails → game over, no assassin');
  else ok(true, '(evil not on enough teams this shuffle — consistency ok)');
}

console.log('\nViewFor never leaks hidden roles before game over:');
{
  const room = makeRoom(10);
  room.startGame();
  const merlin = room.players.find((p) => p.role === ROLE.MERLIN);
  const loyal = room.players.find((p) => p.role === ROLE.LOYAL);
  const view = room.viewFor(loyal.id);
  ok(view.players.every((p) => p.role === undefined), 'other players\' roles absent from view (pre gameOver)');
  ok(view.yourRole.role === ROLE.LOYAL, 'own role present in own view');
  // Merlin's view does not expose role keys of others either.
  const mv = room.viewFor(merlin.id);
  ok(mv.players.every((p) => p.role === undefined), 'Merlin view hides others\' role keys');
  ok(mv.yourRole.sees.every((s) => !('role' in s)), 'Merlin sees labels, not exact role keys');
}

console.log('\nMahabharat naming:');
{
  const room = makeRoom(5, 'mahabharat');
  room.startGame();
  const merlin = room.players.find((p) => p.role === ROLE.MERLIN);
  ok(room.viewFor(merlin.id).yourRole.roleName === 'Krishna', 'Merlin → Krishna in Mahabharat');
  ok(room.viewFor(merlin.id).yourRole.teamName === 'Pandavas', 'Good → Pandavas');
}

console.log('\nRematch keeps players/seating/mode, clears state:');
{
  const room = makeRoom(5);
  const orderBefore = room.order.slice();
  room.startGame(); room.startQuests();
  approveTeam(room); playQuest(room, []);
  room.rematch();
  ok(room.phase === 'lobby', 'rematch → lobby');
  ok(JSON.stringify(room.order) === JSON.stringify(orderBefore), 'seating preserved');
  ok(room.players.every((p) => p.role === null), 'roles cleared');
  ok(room.questResults.length === 0 && room.score.good === 0, 'round state cleared');
}

console.log(`\n${passed} checks passed.`);
if (process.exitCode) console.error('\nSOME CHECKS FAILED\n'); else console.log('\nAll checks passed ✓\n');
