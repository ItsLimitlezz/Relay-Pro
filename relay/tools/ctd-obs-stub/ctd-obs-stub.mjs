#!/usr/bin/env node
// CTD OBS stub: behaves like CTD OBS in supervised mode (headless, under Relay Pro) for tests.
// Usage: see README.md, or `node ctd-obs-stub.mjs --help`.

import { parseConfig, startStub, ConfigError, EXIT_CONFIG } from './lib/stub.mjs';

const HELP = `ctd-obs-stub: CTD OBS supervised mode, faked for tests

Environment (the build contract):
  CTD_OBS_SUPERVISED=1  CTD_OBS_DATA_DIR  CTD_OBS_WEB_PORT (4860)  CTD_OBS_WEB_BASE_PATH (/obs)
  CTD_OBS_WS_PORT (4455)  CTD_OBS_WS_PASSWORD_FILE  CTD_OBS_IDENTITY_FILE
  With CTD_OBS_SUPERVISED=1 the data directory and both files are required.
  CTD_OBS_OUTPUT_LANDSCAPE / CTD_OBS_OUTPUT_VERTICAL (optional output URLs, FFmpeg test pattern)
  CTD_OBS_RELAY_URL + CTD_OBS_RELAY_TOKEN_FILE (+ CTD_OBS_RELAY_PROFILE): the built-in connection.
  With both, the stub acts as the CTD OBS plugin does: it registers as ctd-obs-server and asks
  Relay (loopback only) for its two outputs and, with --input-feed, for a feed to composite.

Options:
  --web-port N --ws-port N --base-path P --data-dir D --password-file F --identity-file F
  --landscape-url URL --vertical-url URL --ffmpeg PATH --publish-on-stream
  --input-feed NAME     composite this feed of Relay's (its name, its slot, or "first") into both
                        outputs, with a magenta block top left; needs the built-in connection
  --relay-poll MS       how often Relay is asked again (default 5000)
  --no-gpu              a server without a graphics card: /healthz says renderer "software" and
                        verticalCanvas false, and nothing is sent to the vertical input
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
Exit codes: 0 after SIGTERM or SIGINT; 78 for a configuration error (no restart will fix it);
1 when a port could not be listened on; the crash code for a simulated crash.
`;

let cfg;
try {
  cfg = parseConfig(process.env, process.argv.slice(2));
} catch (err) {
  process.stderr.write(`ctd-obs-stub: ${err.message}\n`);
  process.exit(EXIT_CONFIG);
}
if (cfg.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

let stub;
try {
  stub = await startStub(cfg);
} catch (err) {
  // A configuration error is exit 78 (the supervisor does not restart on it). Anything else, a port
  // that is still taken say, is exit 1: a restart may fix it.
  if (err instanceof ConfigError) {
    process.stderr.write(`ctd-obs-stub: ${err.message}\n`);
    process.exit(EXIT_CONFIG);
  }
  process.stderr.write(`ctd-obs-stub: ${err.code === 'EADDRINUSE' || err.code === 'EACCES' ? `the web port could not listen (${err.code})` : err.stack || err.message}\n`);
  process.exit(1);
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
    process.exit(1);
  },
);
