#!/usr/bin/env node
// CTD OBS stub: behaves like CTD OBS in supervised mode (headless, under Relay Pro) for tests.
// Usage: see README.md, or `node ctd-obs-stub.mjs --help`.

import { parseConfig, startStub, ConfigError } from './lib/stub.mjs';

const HELP = `ctd-obs-stub: CTD OBS supervised mode, faked for tests

Environment (the build contract):
  CTD_OBS_SUPERVISED=1  CTD_OBS_DATA_DIR  CTD_OBS_WEB_PORT (4860)  CTD_OBS_WEB_BASE_PATH (/obs)
  CTD_OBS_WS_PORT (4455)  CTD_OBS_WS_PASSWORD_FILE  CTD_OBS_IDENTITY_FILE
  CTD_OBS_OUTPUT_LANDSCAPE / CTD_OBS_OUTPUT_VERTICAL (optional output URLs, FFmpeg test pattern)

Options:
  --web-port N --ws-port N --base-path P --data-dir D --password-file F --identity-file F
  --landscape-url URL --vertical-url URL --ffmpeg PATH --publish-on-stream
  --start-delay MS      obs: "starting" and no WebSocket for MS after start
  --listen-delay MS     nothing listens at all for MS
  --crash-after MS      exit (code --crash-code, default 1) MS after becoming ready
  --unhealthy MODES     comma list: crashed, no-outputs, low-fps, high-cpu, hang, starting
  --scenes A,B,C        scene names (default Main,BRB,Ending)
  --ignore-sigterm      keep running on SIGTERM (a stuck child; SIGKILL still works)
  --require-supervised  refuse to start unless CTD_OBS_SUPERVISED=1
  --no-control          no /__stub/ control API
  --quiet               no log lines (the ready line is still printed)
Ports may be 0 (any free port): read them from the ready line on stdout:
  {"ctdObsStub":"ready","webPort":…,"wsPort":…,"pid":…}
`;

let cfg;
try {
  cfg = parseConfig(process.env, process.argv.slice(2));
} catch (err) {
  process.stderr.write(`ctd-obs-stub: ${err.message}\n`);
  process.exit(2);
}
if (cfg.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

let stub;
try {
  stub = await startStub(cfg);
} catch (err) {
  process.stderr.write(`ctd-obs-stub: ${err instanceof ConfigError ? err.message : err.stack || err.message}\n`);
  process.exit(2);
}

const shutdown = async (signal) => {
  if (signal === 'SIGTERM' && stub.ignoreSigterm) {
    process.stdout.write('[ctd-obs-stub] ignoring SIGTERM (--ignore-sigterm)\n');
    return;
  }
  await stub.stop();
  process.exit(0);
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

stub.ready.then(
  ({ webPort, wsPort }) => process.stdout.write(`${JSON.stringify({ ctdObsStub: 'ready', webPort, wsPort, pid: process.pid })}\n`),
  (err) => {
    process.stderr.write(`ctd-obs-stub: obs-websocket could not listen (${err.code || err.message})\n`);
    process.exit(2);
  },
);
