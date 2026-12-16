// A stand-in for CTD OBS (headless) in the supervisor's tests: serves GET /healthz on
// CTD_OBS_WEB_PORT with the contract's body ({ ok, obs, outputs, fps, cpu, skippedFrames }) and
// writes JSON log lines. FAKE_MODE: "serve" (default) keeps running; "crash" exits 1 after
// FAKE_AFTER_MS. R5 builds the full stub (fake obs-websocket and web UI); this is only enough
// for the supervisor.
import fs from 'node:fs';
import http from 'node:http';

const mode = process.env.FAKE_MODE || 'serve';
const log = (level, msg, context) => process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), level, msg, component: 'fake-obs', ...(context ? { context } : {}) })}\n`);

// What it was given (names, and whether the files it was pointed at exist), never their contents.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('CTD_OBS_') || k.startsWith('FAKE_')));
log('info', 'starting', { env, passwordFileExists: fs.existsSync(process.env.CTD_OBS_WS_PASSWORD_FILE || ''), identityFileExists: fs.existsSync(process.env.CTD_OBS_IDENTITY_FILE || '') });

const server = http.createServer((req, res) => {
  if (req.url !== '/healthz') {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, obs: 'running', outputs: { landscape: 'active', vertical: false }, fps: 60, cpu: 12.5, skippedFrames: 3, extra: 'dropped' }));
});
server.listen(Number(process.env.CTD_OBS_WEB_PORT), '127.0.0.1', () => log('info', 'listening', { port: server.address().port }));

if (mode === 'crash') setTimeout(() => process.exit(1), Number(process.env.FAKE_AFTER_MS || 0));
process.on('SIGTERM', () => {
  log('info', 'stopping');
  server.close();
  process.exit(0);
});
