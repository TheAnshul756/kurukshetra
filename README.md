# Kurukshetra — an Avalon-inspired game

A real-time, browser-based social deduction game for **5–15 players**, each on
their own phone or laptop. Inspired by **The Resistance: Avalon**. No installs,
no accounts. Discussion happens in person or on a call; the app handles secret
roles, teams, votes and scoring.

Two interchangeable modes — **Classic** (Merlin/Assassin) and **Mahabharat**
(Krishna/Duryodhan) — share identical rules; only names, text and theme change.

## Why it's safe to play on real devices

The game is **server-authoritative**. All state lives on the server, and every
client is sent *only the information that player is allowed to see*
(`GameRoom.viewFor()` in `game.js` is the single gate). Hidden roles never reach
a player's browser, so they can't be found with dev tools — satisfying the PRD's
"no player can access hidden information" requirement.

## Run it

```bash
npm install
npm start
# → http://localhost:3000
```

The host opens the page, creates a room, and shares the 4-letter code or the
**Copy link** URL. Everyone else joins on their own device. On the same Wi-Fi,
share your machine's LAN address (e.g. `http://192.168.1.20:3000`).

Set a different port with `PORT=8080 npm start`.

## Tests & screenshots

```bash
npm test          # 133 headless engine checks (rules, roles, win conditions…)
npm run test:e2e  # 45 real multi-browser scenarios (join, refresh, leave,
                  #   host migration, reconnect, full game) — needs Chrome
npm run shots     # drives a real 5-player game and saves screenshots
```

### Testing by yourself, one device

Normally one browser = one player. To run several players in one browser for
testing, add a **`?seat=`** label to the URL — each distinct value is its own
player, each with independent session storage:

```
http://localhost:3000/?seat=1   ← player 1
http://localhost:3000/?seat=2   ← player 2   (open in another tab/window)
http://localhost:3000/?seat=3   …
```

Create the room in `?seat=1`, copy the code, and join from the other seats. This
flag only changes which storage key a tab uses; real players never pass it, so
normal play is unaffected.

## How a game flows

1. **Lobby** — host drags players into real seating order, picks mode, and uses
   the recommended setup or customises the roles. Setup auto-balances as people
   join.
2. **Role reveal** — press-and-hold a card to see your secret role and whatever
   your role is allowed to know. Reopenable any time in-game.
3. **Quests** — a leader proposes a team; everyone votes (revealed together, a
   tie is a rejection); the approved team secretly plays Success/Fail. Only the
   number of Fails is shown.
4. Leadership always follows seating order. Five rejections in a row fail that
   one quest for Evil. Three failed quests → Evil wins. Three successes → the
   Assassin gets one guess at Merlin.
5. **Game over** reveals all roles and offers a rematch with the same players.

## Reconnection

Each player's seat is stored in `localStorage`. Refreshing, closing the tab, or
losing signal and coming back drops you straight into the same game with the
same role.

## Project layout

| File | Purpose |
|---|---|
| `game.js` | Pure game engine + per-player view filtering. No I/O. |
| `server.js` | Express static host + WebSocket real-time layer. |
| `public/index.html` · `styles.css` · `app.js` | The responsive client. |
| `test/simulate.js` | Engine validation against the PRD's "Done when" list. |
| `test/shots.js` | Playwright screenshot driver (demo/QA). |

## Deployment

This is a **stateful WebSocket server with in-memory rooms** — perfect for a
game played in one sitting, and it needs **no database**. Deploy it to any
always-on Node host. See **[DEPLOY.md](./DEPLOY.md)** for step-by-step Railway
and Render instructions (a `Dockerfile`, `render.yaml` and `Procfile` are
included). A classic single-function serverless deploy is *not* a good fit,
because rooms and live sockets need one long-running process. For bigger scale,
move room state to Redis and use a shared socket layer — not needed for
friend-group play.

## Not in v1 (per PRD)

Native apps, accounts, public matchmaking, in-app chat, AI players, Lady of the
Lake.
