// Tests for scripts/relay-pro (shell wrapper for import, cli, skp, start commands).
// Run: npx vitest run scripts/relay-pro.test.mjs

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(__dirname, 'relay-pro');
const OVERLAY_DIR = path.resolve(__dirname, '..', '..', 'overlay');

/** @type {string} */
let tmp;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-pro-'));
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** @param {string[]} args */
function run(args) {
  return spawnSync('sh', [SCRIPT, ...args], {
    encoding: 'utf8',
    timeout: 20000,
    env: {
      PATH: process.env.PATH,
      RELAY_PRO_APP: '/nowhere',
      OVERLAY_DIR,
      DATA_DIR: tmp,
    },
  });
}

it('skp --help prints usage and exits 0', () => {
  const r = run(['skp', '--help']);
  expect(r.status).toBe(0);
  expect(r.stderr.startsWith('Usage: skp')).toBe(true);
});

it('skp with no args prints the same help (no server)', () => {
  const r = run(['skp']);
  expect(r.stderr.startsWith('Usage: skp')).toBe(true);
  expect(r.stderr).toBe(run(['skp', '--help']).stderr);
});

it('skp template list creates overlay dir and shows templates', () => {
  const r = run(['skp', 'template', 'list']);
  expect(r.status).toBe(0);
  expect(r.stdout).toContain('com.dprtmnt.chat@');
  expect(fs.existsSync(path.join(tmp, 'overlay'))).toBe(true);
});

it('no command prints relay-pro help and exits 2', () => {
  const r = run([]);
  expect(r.status).toBe(2);
  expect(r.stderr).toContain('relay-pro skp');
});
