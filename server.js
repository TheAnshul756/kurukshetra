// Avalon server: Express static hosting + WebSocket real-time layer.
// All game state lives here in memory; each client receives only its own
// filtered view via GameRoom.viewFor().

import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { GameRoom, makeCode } from './game.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_req, res) => res.json({ ok: true, rooms: rooms.size }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

/** @type {Map<string, GameRoom>} */
const rooms = new Map();
/** socket -> {roomCode, playerId} */
const sockets = new Map();
/** roomCode -> pending reveal timer */
const timers = new Map();
/** playerId -> the player's CURRENT live socket (newest wins; guards reconnect races) */
const liveSocket = new Map();
/** playerId -> lobby prune timer (grace period before an offline lobby seat is dropped) */
const pruneTimers = new Map();

const LOBBY_PRUNE_MS = 60 * 1000;

// Make sure a connected player holds the host role; migrate if the host drops.
function ensureHost(room) {
  if (room.players.some((p) => p.isHost && p.connected)) return;
  const next = room.players.find((p) => p.connected) || room.players[0];
  if (next) { room.players.forEach((p) => { p.isHost = false; }); next.isHost = true; }
}

function clearPrune(playerId) {
  const t = pruneTimers.get(playerId);
  if (t) { clearTimeout(t); pruneTimers.delete(playerId); }
}

// Fully detach a player from live tracking (used on explicit leave / prune).
function forget(playerId) { liveSocket.delete(playerId); clearPrune(playerId); }

function send(ws, type, payload = {}) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type, ...payload }));
}

// Broadcast a personalized view to every connected player in a room.
function broadcast(room) {
  for (const [ws, info] of sockets) {
    if (info.roomCode !== room.code) continue;
    const view = room.viewFor(info.playerId);
    send(ws, 'state', { state: view });
  }
}

// Schedule auto-advance out of transient reveal phases.
function scheduleReveal(room) {
  clearTimeout(timers.get(room.code));
  if (!room.revealUntil) return;
  const delay = Math.max(0, room.revealUntil - Date.now());
  const t = setTimeout(() => {
    room.continueReveal();
    broadcast(room);
    scheduleReveal(room); // chain if it produced another reveal phase
  }, delay + 50);
  timers.set(room.code, t);
}

function cleanupRoom(room) {
  const anyone = room.players.some((p) => p.connected);
  if (!anyone) {
    // Keep briefly for reconnection, then drop if still empty.
    setTimeout(() => {
      const r = rooms.get(room.code);
      if (r && !r.players.some((p) => p.connected)) {
        clearTimeout(timers.get(r.code));
        timers.delete(r.code);
        rooms.delete(r.code);
      }
    }, 5 * 60 * 1000);
  }
}

const handlers = {
  createRoom(ws, msg) {
    const room = new GameRoom();
    while (rooms.has(room.code)) room.code = makeCode(); // guarantee a unique code
    if (msg.mode) room.setMode(msg.mode);
    const player = room.addPlayer(msg.name || 'Host');
    rooms.set(room.code, room);
    bindSocket(ws, room, player);
    broadcast(room);
  },

  joinRoom(ws, msg) {
    const room = rooms.get((msg.code || '').toUpperCase().trim());
    if (!room) return send(ws, 'error', { message: 'Room not found. Check the code.' });
    if (room.phase !== 'lobby') return send(ws, 'error', { message: 'That game has already started.' });
    if (room.players.length >= room.maxPlayers) return send(ws, 'error', { message: 'Room is full (15 players).' });
    const player = room.addPlayer(msg.name || 'Player');
    ensureHost(room);
    bindSocket(ws, room, player);
    broadcast(room);
  },

  rejoin(ws, msg) {
    const room = rooms.get((msg.roomCode || '').toUpperCase().trim());
    if (!room) return send(ws, 'error', { message: 'Your game is no longer available.', fatal: true });
    const player = room.player(msg.playerId);
    if (!player || player.token !== msg.token) {
      return send(ws, 'error', { message: 'Could not restore your seat.', fatal: true });
    }
    player.connected = true;
    clearPrune(player.id);
    ensureHost(room);
    bindSocket(ws, room, player);
    broadcast(room);
  },
};

// Attach a socket to a player, making it that player's current live socket.
function bindSocket(ws, room, player) {
  sockets.set(ws, { roomCode: room.code, playerId: player.id });
  liveSocket.set(player.id, ws);
  send(ws, 'joined', { roomCode: room.code, playerId: player.id, token: player.token });
}

// Actions that require an established session (room + player).
const sessionHandlers = {
  setMode: (room, p, msg) => { if (p.isHost) room.setMode(msg.mode); },
  reorder: (room, p, msg) => { if (p.isHost) room.reorder(msg.order || []); },
  movePlayer: (room, p, msg) => { if (p.isHost) room.movePlayer(msg.playerId, msg.direction); },
  removePlayer: (room, p, msg) => { if (p.isHost && msg.playerId !== p.id) room.removePlayer(msg.playerId); },
  setUseRecommended: (room, p, msg) => { if (p.isHost) room.setUseRecommended(msg.flag); },
  setCustom: (room, p, msg) => { if (p.isHost) room.setCustom(msg.custom || {}); },
  startGame: (room, p, _msg, ws) => {
    if (!p.isHost) return;
    const r = room.startGame();
    if (!r.ok) send(ws, 'error', { message: r.error });
  },
  ready: (room, p) => { room.setReady(p.id); },
  startQuests: (room, p) => {
    // Host can start; or anyone once everyone is ready.
    if (p.isHost || room.allReady()) room.startQuests();
  },
  proposeTeam: (room, p, msg, ws) => {
    const r = room.proposeTeam(p.id, msg.members || []);
    if (!r.ok) send(ws, 'error', { message: r.error });
  },
  vote: (room, p, msg, ws) => {
    const r = room.castVote(p.id, msg.vote);
    if (!r.ok && r.error) send(ws, 'error', { message: r.error });
  },
  playCard: (room, p, msg, ws) => {
    const r = room.castCard(p.id, msg.card);
    if (!r.ok && r.error) send(ws, 'error', { message: r.error });
  },
  skipReveal: (room, p) => { if (p.isHost) room.continueReveal(); },
  assassinGuess: (room, p, msg, ws) => {
    const r = room.assassinGuess(p.id, msg.targetId);
    if (!r.ok && r.error) send(ws, 'error', { message: r.error });
  },
  rematch: (room, p) => { if (p.isHost) room.rematch(); },
  leave: (room, p, _msg, ws) => {
    forget(p.id);
    sockets.delete(ws);
    // In lobby or after the game, drop the seat entirely. Mid-game, keep the
    // seat (so team sizes / leader order stay valid) but mark them gone.
    if (room.phase === 'lobby' || room.phase === 'gameOver') room.removePlayer(p.id);
    else p.connected = false;
    ensureHost(room);
    send(ws, 'left');
    broadcast(room);
    cleanupRoom(room);
  },
};

// Heartbeat: hosting proxies (Railway, Render, etc.) close idle WebSockets,
// often within ~60s. Ping every 30s to keep the pipe warm and reap dead sockets.
wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    const type = msg.type;

    if (handlers[type]) {
      try { handlers[type](ws, msg); } catch (e) { send(ws, 'error', { message: 'Something went wrong.' }); }
      return;
    }

    const info = sockets.get(ws);
    if (!info) return send(ws, 'error', { message: 'Not in a room.' });
    const room = rooms.get(info.roomCode);
    if (!room) return send(ws, 'error', { message: 'Room closed.', fatal: true });
    const player = room.player(info.playerId);
    if (!player) return send(ws, 'error', { message: 'You left this room.', fatal: true });

    const fn = sessionHandlers[type];
    if (!fn) return;
    try {
      fn(room, player, msg, ws);
      broadcast(room);
      scheduleReveal(room);
    } catch (e) {
      send(ws, 'error', { message: 'Something went wrong.' });
    }
  });

  ws.on('close', () => {
    const info = sockets.get(ws);
    sockets.delete(ws);
    if (!info) return;

    // If the player already reconnected on a newer socket (e.g. a refresh),
    // this stale close must NOT touch them. This guards the reconnect race that
    // otherwise drops a refreshing player from everyone else's view.
    if (liveSocket.get(info.playerId) !== ws) return;
    liveSocket.delete(info.playerId);

    const room = rooms.get(info.roomCode);
    if (!room) return;
    const player = room.player(info.playerId);
    if (!player) return;

    player.connected = false;
    ensureHost(room);
    broadcast(room);

    if (room.phase === 'lobby') {
      // Hold the seat briefly so a refresh reconnects into it; drop it if they
      // don't come back.
      clearPrune(player.id);
      pruneTimers.set(player.id, setTimeout(() => {
        pruneTimers.delete(player.id);
        const r = rooms.get(info.roomCode);
        if (!r) return;
        const p = r.player(info.playerId);
        if (!p || p.connected) return; // came back
        r.removePlayer(info.playerId);
        ensureHost(r);
        broadcast(r);
        cleanupRoom(r);
      }, LOBBY_PRUNE_MS));
    }
    cleanupRoom(room);
  });
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch { /* socket already gone */ }
  }
}, 30000);
wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, () => {
  console.log(`\n  Avalon running → http://localhost:${PORT}\n`);
});
