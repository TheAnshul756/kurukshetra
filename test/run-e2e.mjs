// One-command e2e: boots the server on a scratch port, runs the integration
// suite against it, then shuts the server down. Exit code reflects the tests.
import { spawn } from 'node:child_process';
import http from 'node:http';

const PORT = process.env.E2E_PORT || 3131;
const BASE = `http://localhost:${PORT}`;

const server = spawn('node', ['server.js'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'inherit' });

function waitForServer(tries = 40) {
  return new Promise((resolve, reject) => {
    const tick = () => {
      http.get(`${BASE}/health`, (res) => { res.resume(); resolve(); })
        .on('error', () => { if (--tries <= 0) reject(new Error('server did not start')); else setTimeout(tick, 150); });
    };
    tick();
  });
}

try {
  await waitForServer();
  const tests = spawn('node', ['test/integration.mjs'], { env: { ...process.env, BASE }, stdio: 'inherit' });
  const code = await new Promise((r) => tests.on('exit', r));
  server.kill();
  process.exit(code || 0);
} catch (e) {
  console.error(e);
  server.kill();
  process.exit(1);
}
