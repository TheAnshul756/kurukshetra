// Avalon game engine — pure game logic, no I/O.
// Server-authoritative: the only way a client learns hidden information is
// through viewFor(playerId), which returns ONLY what that player may see.

import crypto from 'node:crypto';

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------
export const ROLE = {
  MERLIN: 'MERLIN',
  PERCIVAL: 'PERCIVAL',
  LOYAL: 'LOYAL',
  ASSASSIN: 'ASSASSIN',
  MORGANA: 'MORGANA',
  MORDRED: 'MORDRED',
  OBERON: 'OBERON',
  MINION: 'MINION',
};

export const GOOD_ROLES = new Set([ROLE.MERLIN, ROLE.PERCIVAL, ROLE.LOYAL]);
export const EVIL_ROLES = new Set([ROLE.ASSASSIN, ROLE.MORGANA, ROLE.MORDRED, ROLE.OBERON, ROLE.MINION]);
export const isEvil = (role) => EVIL_ROLES.has(role);

// Mode-specific display names.
const NAMES = {
  classic: {
    team: { good: 'Good', evil: 'Evil' },
    role: {
      MERLIN: 'Merlin', PERCIVAL: 'Percival', LOYAL: 'Loyal Servant',
      ASSASSIN: 'Assassin', MORGANA: 'Morgana', MORDRED: 'Mordred',
      OBERON: 'Oberon', MINION: 'Minion',
    },
  },
  mahabharat: {
    team: { good: 'Pandavas', evil: 'Kauravas' },
    role: {
      MERLIN: 'Krishna', PERCIVAL: 'Arjun', LOYAL: 'Pandava',
      ASSASSIN: 'Duryodhan', MORGANA: 'Shakuni', MORDRED: 'Karna',
      OBERON: 'Dhritarashtra', MINION: 'Kaurava',
    },
  },
};

export function roleName(mode, role) {
  return (NAMES[mode] || NAMES.classic).role[role];
}
export function teamName(mode, side) {
  return (NAMES[mode] || NAMES.classic).team[side];
}

// ---------------------------------------------------------------------------
// Recommended setups per player count
// teams = team size for quests 1..5
// ---------------------------------------------------------------------------
export const SETUPS = {
  5:  { good: 3, evil: 2, teams: [2, 3, 2, 3, 3], evil_roles: [ROLE.ASSASSIN, ROLE.MORGANA] },
  6:  { good: 4, evil: 2, teams: [2, 3, 4, 3, 4], evil_roles: [ROLE.ASSASSIN, ROLE.MORGANA] },
  7:  { good: 4, evil: 3, teams: [2, 3, 3, 4, 4], evil_roles: [ROLE.ASSASSIN, ROLE.MORGANA, ROLE.OBERON] },
  8:  { good: 5, evil: 3, teams: [3, 4, 4, 5, 5], evil_roles: [ROLE.ASSASSIN, ROLE.MORGANA, ROLE.MINION] },
  9:  { good: 6, evil: 3, teams: [3, 4, 4, 5, 5], evil_roles: [ROLE.ASSASSIN, ROLE.MORGANA, ROLE.MORDRED] },
  10: { good: 6, evil: 4, teams: [3, 4, 4, 5, 5], evil_roles: [ROLE.ASSASSIN, ROLE.MORGANA, ROLE.MORDRED, ROLE.OBERON] },
  11: { good: 7, evil: 4, teams: [4, 5, 5, 6, 6], evil_roles: [ROLE.ASSASSIN, ROLE.MORGANA, ROLE.MORDRED, ROLE.OBERON], experimental: true },
  12: { good: 7, evil: 5, teams: [4, 5, 5, 6, 6], evil_roles: [ROLE.ASSASSIN, ROLE.MORGANA, ROLE.MORDRED, ROLE.OBERON, ROLE.MINION], experimental: true },
  13: { good: 8, evil: 5, teams: [5, 6, 6, 7, 7], evil_roles: [ROLE.ASSASSIN, ROLE.MORGANA, ROLE.MORDRED, ROLE.OBERON, ROLE.MINION], experimental: true },
  14: { good: 9, evil: 5, teams: [5, 6, 6, 7, 7], evil_roles: [ROLE.ASSASSIN, ROLE.MORGANA, ROLE.MORDRED, ROLE.OBERON, ROLE.MINION], experimental: true },
  15: { good: 9, evil: 6, teams: [5, 6, 6, 7, 7], evil_roles: [ROLE.ASSASSIN, ROLE.MORGANA, ROLE.MORDRED, ROLE.OBERON, ROLE.MINION, ROLE.MINION], experimental: true },
};

export const MIN_PLAYERS = 5;
export const MAX_PLAYERS = 15;

// Quest 4 needs 2 fails with 7+ players.
export function failsNeeded(playerCount, questNumber) {
  return playerCount >= 7 && questNumber === 4 ? 2 : 1;
}

// Priority for evil "order numbers" shown on the private role screen.
const EVIL_ORDER_PRIORITY = { MINION: 0, ASSASSIN: 1, MORGANA: 2, MORDRED: 3 };

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export function makeCode() {
  // Unambiguous characters only.
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 4; i++) s += chars[crypto.randomInt(chars.length)];
  return s;
}

// Transient reveal phases pause the game so everyone can see an outcome.
export const REVEAL_MS = 4500;

export class GameRoom {
  constructor() {
    this.code = makeCode();
    this.players = []; // {id, name, token, connected, isHost, role}
    this.order = [];   // array of playerIds = seating order
    this.mode = 'classic';
    this.phase = 'lobby'; // lobby | roleReveal | teamBuilding | voting | voteReveal | questPlay | questReveal | assassin | gameOver
    this.useRecommended = true;
    this.custom = null; // custom setup config when useRecommended=false

    // Round state
    this.leaderIndex = 0;
    this.questNumber = 1;
    this.rejectionCount = 0;
    this.proposal = null; // {leaderId, members:[ids]}
    this.votes = {};      // playerId -> 'approve'|'reject'
    this.lastVote = null; // {approved, votes:[{id,name,vote}]}
    this.cards = {};      // playerId -> 'success'|'fail'
    this.lastQuest = null;// transient result for questReveal
    this.questResults = [];// [{quest, teamSize, failsNeeded, fails, result}]
    this.voteHistory = []; // [{quest, attempt, leaderName, team:[names], votes:[{name,vote}], result}]
    this.score = { good: 0, evil: 0 };
    this.ready = new Set();
    this.assassinTargetId = null;
    this.winner = null;    // 'good' | 'evil'
    this.revealUntil = 0;  // timestamp; server uses this to auto-advance
    this.gameCount = 0;
  }

  // ---- player management -------------------------------------------------
  player(id) { return this.players.find((p) => p.id === id); }
  get host() { return this.players.find((p) => p.isHost); }

  addPlayer(name) {
    const id = crypto.randomUUID();
    const token = crypto.randomUUID();
    const isHost = this.players.length === 0;
    const p = { id, name: name.trim().slice(0, 24) || 'Player', token, connected: true, isHost, role: null };
    this.players.push(p);
    this.order.push(id);
    return p;
  }

  removePlayer(id) {
    this.players = this.players.filter((p) => p.id !== id);
    this.order = this.order.filter((pid) => pid !== id);
    this.ready.delete(id);
    // Reassign host if needed.
    if (!this.players.some((p) => p.isHost) && this.players.length) {
      this.players[0].isHost = true;
    }
  }

  renameOk(name) { return typeof name === 'string' && name.trim().length > 0; }

  // ---- lobby -------------------------------------------------------------
  setMode(mode) {
    if (this.phase !== 'lobby') return;
    if (mode === 'classic' || mode === 'mahabharat') this.mode = mode;
  }

  reorder(ids) {
    if (this.phase !== 'lobby') return;
    // Only accept a permutation of current player ids.
    const set = new Set(this.order);
    if (ids.length !== this.order.length) return;
    for (const id of ids) if (!set.has(id)) return;
    this.order = ids.slice();
  }

  movePlayer(id, dir) {
    if (this.phase !== 'lobby') return;
    const i = this.order.indexOf(id);
    if (i < 0) return;
    const j = dir === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= this.order.length) return;
    [this.order[i], this.order[j]] = [this.order[j], this.order[i]];
  }

  setUseRecommended(flag) {
    if (this.phase !== 'lobby') return;
    this.useRecommended = !!flag;
    if (this.useRecommended) this.custom = null;
    else if (!this.custom) this.custom = this.defaultCustom();
  }

  defaultCustom() {
    const base = SETUPS[Math.min(Math.max(this.players.length, MIN_PLAYERS), MAX_PLAYERS)];
    const minions = base ? base.evil_roles.filter((r) => r === ROLE.MINION).length : 0;
    return {
      percival: base ? base.evil_roles.includes(ROLE.MORGANA) : true, // Percival paired with Morgana by convention
      morgana: base ? base.evil_roles.includes(ROLE.MORGANA) : true,
      mordred: base ? base.evil_roles.includes(ROLE.MORDRED) : false,
      oberon: base ? base.evil_roles.includes(ROLE.OBERON) : false,
      minions,
    };
  }

  setCustom(cfg) {
    if (this.phase !== 'lobby' || this.useRecommended) return;
    this.custom = {
      percival: !!cfg.percival,
      morgana: !!cfg.morgana,
      mordred: !!cfg.mordred,
      oberon: !!cfg.oberon,
      minions: Math.max(0, Math.min(6, parseInt(cfg.minions, 10) || 0)),
    };
  }

  // Resolve the role list (one role per player). Returns {ok, error, roleList, base}.
  resolveSetup() {
    const n = this.players.length;
    const base = SETUPS[n];
    if (!base) return { ok: false, error: `Need ${MIN_PLAYERS}–${MAX_PLAYERS} players (currently ${n}).` };

    if (this.useRecommended) {
      const roleList = this.buildRoleList(base.good, base.evil_roles);
      return { ok: true, roleList, base };
    }

    // Custom: Merlin + Assassin mandatory, loyal servants fill the rest.
    const c = this.custom || this.defaultCustom();
    const evilRoles = [ROLE.ASSASSIN];
    if (c.morgana) evilRoles.push(ROLE.MORGANA);
    if (c.mordred) evilRoles.push(ROLE.MORDRED);
    if (c.oberon) evilRoles.push(ROLE.OBERON);
    for (let i = 0; i < c.minions; i++) evilRoles.push(ROLE.MINION);

    if (evilRoles.length > base.evil) {
      return { ok: false, error: `Too many Evil roles: ${evilRoles.length} chosen, but this player count allows ${base.evil}.` };
    }
    if (evilRoles.length < base.evil) {
      return { ok: false, error: `Not enough Evil roles: ${evilRoles.length} chosen, but this player count needs ${base.evil}. Add minions.` };
    }
    if (c.morgana === false && c.percival === true) {
      // Percival with no Morgana is allowed (sees only Merlin) — not an error.
    }
    const goodSpecials = c.percival ? 1 : 0; // Merlin always present
    const loyal = base.good - 1 - goodSpecials;
    if (loyal < 0) return { ok: false, error: `Too many Good special roles for this player count.` };

    const goodRolesList = [ROLE.MERLIN];
    if (c.percival) goodRolesList.push(ROLE.PERCIVAL);
    for (let i = 0; i < loyal; i++) goodRolesList.push(ROLE.LOYAL);

    const roleList = [...goodRolesList, ...evilRoles];
    if (roleList.length !== n) {
      return { ok: false, error: `Setup produces ${roleList.length} roles for ${n} players.` };
    }
    return { ok: true, roleList, base };
  }

  buildRoleList(goodCount, evilRoles) {
    const good = [ROLE.MERLIN, ROLE.PERCIVAL];
    for (let i = 0; i < goodCount - 2; i++) good.push(ROLE.LOYAL);
    return [...good, ...evilRoles];
  }

  // ---- start -------------------------------------------------------------
  startGame() {
    if (this.phase !== 'lobby') return { ok: false, error: 'Game already started.' };
    const setup = this.resolveSetup();
    if (!setup.ok) return setup;

    // Assign roles randomly across players (seating order is independent).
    const roles = shuffle(setup.roleList);
    const ids = shuffle(this.players.map((p) => p.id));
    ids.forEach((id, i) => { this.player(id).role = roles[i]; });

    this.computeKnowledge();

    this.leaderIndex = crypto.randomInt(this.order.length);
    this.questNumber = 1;
    this.rejectionCount = 0;
    this.proposal = null;
    this.votes = {};
    this.lastVote = null;
    this.cards = {};
    this.lastQuest = null;
    this.questResults = [];
    this.voteHistory = [];
    this.score = { good: 0, evil: 0 };
    this.assassinTargetId = null;
    this.winner = null;
    this.ready = new Set();
    this.resolvedSetup = setup;
    this.gameCount += 1;
    this.phase = 'roleReveal';
    return { ok: true };
  }

  // Compute each player's private knowledge + evil order numbers.
  computeKnowledge() {
    const mode = this.mode;
    const evilInPlay = this.players.filter((p) => isEvil(p.role));
    const morganaInPlay = this.players.some((p) => p.role === ROLE.MORGANA);

    // Evil order numbers (Oberon excluded).
    const ordered = evilInPlay
      .filter((p) => p.role !== ROLE.OBERON)
      .sort((a, b) => EVIL_ORDER_PRIORITY[a.role] - EVIL_ORDER_PRIORITY[b.role]);
    const orderMap = {};
    ordered.forEach((p, i) => { orderMap[p.id] = i + 1; });

    for (const p of this.players) {
      const info = { sees: [], note: '', orderNumber: orderMap[p.id] ?? null };

      if (p.role === ROLE.MERLIN) {
        // All evil except Mordred (Oberon IS visible to Merlin).
        for (const e of evilInPlay) {
          if (e.role === ROLE.MORDRED) continue;
          info.sees.push({ id: e.id, name: e.name, label: teamName(mode, 'evil') });
        }
        info.sees = shuffle(info.sees);
        info.note = `These players are ${teamName(mode, 'evil')} — but you do not know their exact roles. Never reveal that you know.`;
      } else if (p.role === ROLE.PERCIVAL) {
        const targets = this.players.filter((q) => q.role === ROLE.MERLIN || q.role === ROLE.MORGANA);
        const label = morganaInPlay
          ? `${roleName(mode, ROLE.MERLIN)} or ${roleName(mode, ROLE.MORGANA)}`
          : roleName(mode, ROLE.MERLIN);
        for (const t of targets) info.sees.push({ id: t.id, name: t.name, label });
        info.sees = shuffle(info.sees);
        info.note = morganaInPlay
          ? `One of these is ${roleName(mode, ROLE.MERLIN)} and one is ${roleName(mode, ROLE.MORGANA)} — you don't know which.`
          : `This is ${roleName(mode, ROLE.MERLIN)}.`;
      } else if (isEvil(p.role) && p.role !== ROLE.OBERON) {
        for (const e of evilInPlay) {
          if (e.id === p.id || e.role === ROLE.OBERON) continue;
          info.sees.push({ id: e.id, name: e.name, label: roleName(mode, e.role), orderNumber: orderMap[e.id] ?? null });
        }
        info.sees.sort((a, b) => (a.orderNumber ?? 99) - (b.orderNumber ?? 99));
        info.note = this.players.some((q) => q.role === ROLE.OBERON)
          ? `${roleName(mode, ROLE.OBERON)} also fights for ${teamName(mode, 'evil')}, but is hidden from you.`
          : '';
      } else if (p.role === ROLE.OBERON) {
        info.note = `You fight for ${teamName(mode, 'evil')}, but you know no one and no one knows you.`;
      } else {
        // Loyal servant
        info.note = `You know nothing of the others. Trust carefully.`;
      }
      p.knowledge = info;
    }
  }

  setReady(id) {
    if (this.phase !== 'roleReveal') return;
    this.ready.add(id);
  }

  allReady() {
    return this.phase === 'roleReveal' && this.ready.size >= this.players.length;
  }

  startQuests() {
    if (this.phase !== 'roleReveal') return { ok: false };
    this.phase = 'teamBuilding';
    return { ok: true };
  }

  // ---- team building -----------------------------------------------------
  currentLeaderId() { return this.order[this.leaderIndex]; }
  nextLeaderId() { return this.order[(this.leaderIndex + 1) % this.order.length]; }
  teamSize() { return this.resolvedSetup.base.teams[this.questNumber - 1]; }
  isFinalVote() { return this.rejectionCount >= 4; }

  proposeTeam(leaderId, members) {
    if (this.phase !== 'teamBuilding') return { ok: false, error: 'Not proposing right now.' };
    if (leaderId !== this.currentLeaderId()) return { ok: false, error: 'Only the leader can propose a team.' };
    const need = this.teamSize();
    const uniq = [...new Set(members)];
    if (uniq.length !== need) return { ok: false, error: `Select exactly ${need} players.` };
    for (const id of uniq) if (!this.player(id)) return { ok: false, error: 'Invalid team member.' };
    this.proposal = { leaderId, members: uniq };
    this.votes = {};
    this.phase = 'voting';
    return { ok: true };
  }

  // ---- voting ------------------------------------------------------------
  castVote(id, vote) {
    if (this.phase !== 'voting') return { ok: false };
    if (!this.player(id)) return { ok: false };
    if (vote !== 'approve' && vote !== 'reject') return { ok: false };
    this.votes[id] = vote;
    if (Object.keys(this.votes).length >= this.players.length) this.resolveVotes();
    return { ok: true };
  }

  resolveVotes() {
    const entries = this.order.map((id) => {
      const p = this.player(id);
      return { id, name: p.name, vote: this.votes[id] || 'reject' };
    });
    const approvals = entries.filter((e) => e.vote === 'approve').length;
    const approved = approvals > this.players.length / 2; // tie = rejection
    this.lastVote = { approved, votes: entries, approvals, rejections: this.players.length - approvals };

    const leaderName = this.player(this.proposal.leaderId).name;
    const teamNames = this.proposal.members.map((id) => this.player(id).name);
    this.voteHistory.push({
      quest: this.questNumber,
      attempt: this.rejectionCount + 1,
      leaderName,
      team: teamNames,
      votes: entries.map((e) => ({ name: e.name, vote: e.vote })),
      result: approved ? 'approved' : 'rejected',
    });

    this.phase = 'voteReveal';
    this.revealUntil = Date.now() + REVEAL_MS;
  }

  // Called by server when revealUntil passes (or host skips).
  continueReveal() {
    if (this.phase === 'voteReveal') {
      if (this.lastVote.approved) {
        this.rejectionCount = 0; // reset on approval
        this.cards = {};
        this.phase = 'questPlay';
      } else {
        this.rejectionCount += 1;
        if (this.rejectionCount >= 5) {
          this.failQuestByRejection();
        } else {
          this.advanceLeader();
          this.proposal = null;
          this.phase = 'teamBuilding';
        }
      }
      this.revealUntil = 0;
    } else if (this.phase === 'questReveal') {
      this.revealUntil = 0;
      this.afterQuest();
    }
  }

  failQuestByRejection() {
    this.questResults.push({
      quest: this.questNumber,
      teamSize: this.teamSize(),
      failsNeeded: failsNeeded(this.players.length, this.questNumber),
      fails: null,
      result: 'failedByRejection',
    });
    this.score.evil += 1;
    this.proposal = null;
    this.rejectionCount = 0;
    if (this.checkWin()) return;
    this.questNumber += 1;
    this.advanceLeader();
    this.phase = 'teamBuilding';
  }

  advanceLeader() {
    this.leaderIndex = (this.leaderIndex + 1) % this.order.length;
  }

  // ---- quest play --------------------------------------------------------
  onTeam(id) { return this.proposal && this.proposal.members.includes(id); }

  castCard(id, card) {
    if (this.phase !== 'questPlay') return { ok: false, error: 'No quest in progress.' };
    if (!this.onTeam(id)) return { ok: false, error: 'You are not on this quest.' };
    const p = this.player(id);
    if (card !== 'success' && card !== 'fail') return { ok: false };
    if (card === 'fail' && GOOD_ROLES.has(p.role)) {
      return { ok: false, error: 'You may only play Success.' };
    }
    this.cards[id] = card;
    if (Object.keys(this.cards).length >= this.proposal.members.length) this.resolveQuest();
    return { ok: true };
  }

  resolveQuest() {
    const need = failsNeeded(this.players.length, this.questNumber);
    const fails = this.proposal.members.filter((id) => this.cards[id] === 'fail').length;
    const success = fails < need;
    this.lastQuest = { quest: this.questNumber, fails, failsNeeded: need, success, teamSize: this.teamSize() };
    this.questResults.push({
      quest: this.questNumber,
      teamSize: this.teamSize(),
      failsNeeded: need,
      fails,
      result: success ? 'success' : 'fail',
    });
    if (success) this.score.good += 1; else this.score.evil += 1;
    this.phase = 'questReveal';
    this.revealUntil = Date.now() + REVEAL_MS;
  }

  afterQuest() {
    if (this.checkWin()) return;
    this.questNumber += 1;
    this.rejectionCount = 0;
    this.proposal = null;
    this.advanceLeader();
    this.phase = 'teamBuilding';
  }

  // Returns true if the game ended or moved to assassin phase.
  checkWin() {
    if (this.score.evil >= 3) {
      this.winner = 'evil';
      this.phase = 'gameOver';
      return true;
    }
    if (this.score.good >= 3) {
      this.phase = 'assassin';
      return true;
    }
    return false;
  }

  // ---- assassin ----------------------------------------------------------
  assassinId() {
    const p = this.players.find((q) => q.role === ROLE.ASSASSIN);
    return p ? p.id : null;
  }

  assassinGuess(byId, targetId) {
    if (this.phase !== 'assassin') return { ok: false };
    if (byId !== this.assassinId()) return { ok: false, error: 'Only the Assassin may guess.' };
    const target = this.player(targetId);
    if (!target) return { ok: false, error: 'Invalid target.' };
    this.assassinTargetId = targetId;
    this.winner = target.role === ROLE.MERLIN ? 'evil' : 'good';
    this.phase = 'gameOver';
    return { ok: true };
  }

  // ---- rematch -----------------------------------------------------------
  rematch() {
    // Keep players, seating order and mode; clear roles and round state.
    this.phase = 'lobby';
    for (const p of this.players) { p.role = null; p.knowledge = null; }
    this.ready = new Set();
    this.winner = null;
    this.assassinTargetId = null;
    this.proposal = null;
    this.votes = {};
    this.lastVote = null;
    this.cards = {};
    this.lastQuest = null;
    this.questResults = [];
    this.voteHistory = [];
    this.score = { good: 0, evil: 0 };
    this.rejectionCount = 0;
    this.questNumber = 1;
    this.revealUntil = 0;
  }

  // ---- per-player filtered view -----------------------------------------
  // This is the ONLY place hidden info is gated. A client receives exactly this.
  viewFor(id) {
    const me = this.player(id);
    const mode = this.mode;
    const over = this.phase === 'gameOver';

    const players = this.order.map((pid, seat) => {
      const p = this.player(pid);
      const row = {
        id: p.id,
        name: p.name,
        connected: p.connected,
        isHost: p.isHost,
        seat,
        isYou: p.id === id,
      };
      // Reveal roles only at game over.
      if (over) {
        row.role = p.role;
        row.roleName = roleName(mode, p.role);
        row.team = isEvil(p.role) ? 'evil' : 'good';
      }
      return row;
    });

    const view = {
      code: this.code,
      mode,
      phase: this.phase,
      you: me ? { id: me.id, name: me.name, isHost: me.isHost } : null,
      players,
      order: this.order,
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      useRecommended: this.useRecommended,
      custom: this.custom,
      score: this.score,
      questResults: this.questResults,
      voteHistory: this.voteHistory,
      revealUntil: this.revealUntil,
    };

    // Setup preview (public: everyone knows which roles are in the game).
    const setup = this.resolveSetup();
    if (setup.ok) {
      const counts = {};
      for (const r of setup.roleList) counts[r] = (counts[r] || 0) + 1;
      view.setupPreview = {
        valid: true,
        experimental: !!setup.base.experimental,
        teams: setup.base.teams,
        good: setup.base.good,
        evil: setup.base.evil,
        roles: Object.entries(counts).map(([r, n]) => ({ role: r, name: roleName(mode, r), count: n, evil: isEvil(r) })),
        fourthQuestTwoFails: this.players.length >= 7,
      };
    } else {
      view.setupPreview = { valid: false, error: setup.error };
    }

    if (this.phase !== 'lobby' && this.resolvedSetup) {
      view.round = {
        questNumber: this.questNumber,
        teamSize: this.resolvedSetup.base.teams[this.questNumber - 1],
        teams: this.resolvedSetup.base.teams,
        leaderId: this.currentLeaderId(),
        leaderName: this.player(this.currentLeaderId())?.name,
        nextLeaderId: this.nextLeaderId(),
        nextLeaderName: this.player(this.nextLeaderId())?.name,
        rejectionCount: this.rejectionCount,
        isFinalVote: this.isFinalVote(),
        fourthQuestTwoFails: this.players.length >= 7,
        experimental: !!this.resolvedSetup.base.experimental,
      };
    }

    // Private role (persists so the player can reopen their role screen).
    if (me && me.role) {
      view.yourRole = {
        role: me.role,
        roleName: roleName(mode, me.role),
        isEvil: isEvil(me.role),
        teamName: teamName(mode, isEvil(me.role) ? 'evil' : 'good'),
        orderNumber: me.knowledge?.orderNumber ?? null,
        sees: me.knowledge?.sees ?? [],
        note: me.knowledge?.note ?? '',
        canFail: isEvil(me.role),
      };
    }

    if (this.phase === 'roleReveal') {
      view.readyCount = this.ready.size;
      view.youReady = this.ready.has(id);
    }

    if (this.phase === 'teamBuilding') {
      view.proposing = { leaderId: this.currentLeaderId(), need: this.teamSize() };
    }

    if (this.phase === 'voting' && this.proposal) {
      view.voting = {
        leaderName: this.player(this.proposal.leaderId).name,
        team: this.proposal.members.map((mid) => ({ id: mid, name: this.player(mid).name })),
        youVoted: this.votes[id] !== undefined,
        votedCount: Object.keys(this.votes).length,
        total: this.players.length,
      };
    }

    if (this.phase === 'voteReveal' && this.lastVote) {
      view.voteReveal = {
        approved: this.lastVote.approved,
        approvals: this.lastVote.approvals,
        rejections: this.lastVote.rejections,
        votes: this.lastVote.votes,
        team: this.proposal ? this.proposal.members.map((mid) => this.player(mid).name) : [],
        leaderName: this.proposal ? this.player(this.proposal.leaderId).name : '',
      };
    }

    if (this.phase === 'questPlay' && this.proposal) {
      view.questPlay = {
        team: this.proposal.members.map((mid) => ({ id: mid, name: this.player(mid).name })),
        onTeam: this.onTeam(id),
        youPlayed: this.cards[id] !== undefined,
        playedCount: Object.keys(this.cards).length,
        teamSize: this.proposal.members.length,
      };
    }

    if (this.phase === 'questReveal' && this.lastQuest) {
      view.questReveal = this.lastQuest;
    }

    if (this.phase === 'assassin') {
      view.assassin = {
        assassinId: this.assassinId(),
        assassinName: this.player(this.assassinId())?.name,
        youAreAssassin: id === this.assassinId(),
        // candidates = good players only? Assassin may guess any good player.
        candidates: this.players
          .filter((p) => !isEvil(p.role))
          .map((p) => ({ id: p.id, name: p.name })),
      };
    }

    if (over) {
      view.gameOver = {
        winner: this.winner,
        winnerName: teamName(mode, this.winner),
        assassinTargetId: this.assassinTargetId,
        assassinTargetName: this.assassinTargetId ? this.player(this.assassinTargetId)?.name : null,
        merlinId: this.players.find((p) => p.role === ROLE.MERLIN)?.id,
        roles: this.players.map((p) => ({
          id: p.id, name: p.name, role: p.role, roleName: roleName(mode, p.role),
          team: isEvil(p.role) ? 'evil' : 'good',
        })),
      };
    }

    return view;
  }
}
