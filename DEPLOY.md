# Deploying Avalon

The app is an always-on Node server with in-memory rooms and live WebSockets.
**No database is required.** Host it on any platform that keeps one process
running and supports WebSockets. Two easy options below.

What's already set up for you:
- `server.js` reads `process.env.PORT` and binds all interfaces.
- WebSocket heartbeat (30s) keeps connections alive through platform proxies.
- `Dockerfile` + `render.yaml` + `Procfile` for zero-config deploys.
- Production installs exclude the Playwright screenshot tooling.

---

## Option A — Railway (fastest, no GitHub needed)

1. Install the CLI and log in (run these yourself in a terminal):
   ```bash
   npm i -g @railway/cli
   railway login
   ```
2. From the project folder, create a project and deploy:
   ```bash
   cd avalon
   railway init           # name it "avalon"
   railway up             # builds the Dockerfile and deploys
   ```
3. Give it a public URL:
   ```bash
   railway domain
   ```
   Railway prints something like `https://avalon-production.up.railway.app`.
   That's the link you share with players.

Railway auto-detects the `Dockerfile`, so the build is deterministic. It sets
`PORT` for you. No extra config, no database.

---

## Option B — Render (via GitHub + Blueprint)

Render deploys from a Git repo.

1. Put the project on GitHub (run yourself):
   ```bash
   cd avalon
   git init && git add -A && git commit -m "Avalon"
   # create an empty GitHub repo, then:
   git remote add origin https://github.com/<you>/avalon.git
   git push -u origin main
   ```
2. In the Render dashboard: **New + → Blueprint**, pick the repo. Render reads
   `render.yaml` and provisions a free web service with `/health` checks.
3. Click **Apply**. When it's live, Render shows a URL like
   `https://avalon.onrender.com` — share that.

> **Render free tier note:** free web services sleep after ~15 min with no
> traffic and cold-start in under a minute. Fine for starting a session, but if
> a game sits idle it may need a few seconds to wake. Railway (Option A) has no
> idle sleep within its usage credits, so it's the smoother choice for live play.
> To upgrade on Render, change `plan: free` to `plan: starter` in `render.yaml`.

---

## After deploying

- Open the URL, create a room, hit **Copy link**, and send it to your group.
- The link already carries the room code (`…?room=ABCD`), so friends land on the
  join screen with the code filled in.
- Reconnection is automatic: refreshing or losing signal returns a player to the
  same seat and role.

## Scaling beyond a single process (optional, not needed for friends)

Rooms live in one process's memory, so a redeploy or crash ends in-progress
games, and you can't run more than one instance. If you ever need persistence or
horizontal scale, move room state into Redis (e.g. Upstash) and add a shared
pub/sub so any instance can serve any socket. For friend-group play this is
unnecessary.
