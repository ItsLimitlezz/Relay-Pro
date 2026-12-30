#!/usr/bin/env node
// Downloads pinned MediaMTX + FFmpeg static builds and Cloudflare's cloudflared (remote access without
// port forwarding, Relay Pro §5) into ./tools (or --dest), and on Linux builds the pinned SRTLA
// receiver + sender (BELABOX/srtla, plain C; docs/SRTLA.md) when a C compiler, make and git are there.
// Without them SRTLA is skipped with a message (Relay runs without it: SRTLA shows as off).
//
//   node scripts/setup-tools.mjs [--os linux|win32|darwin] [--arch x64|arm64] [--dest <dir>] [--force] [--skip-srtla] [--skip-cloudflared]
//
// --skip-srtla --srtla-built <commit>: srtla_rec is built elsewhere at that commit (the Dockerfile's own
// srtla stage): nothing is built here, and versions.json records it (it must be the pinned commit).
//
// Plain Node ESM, no dependencies. Archives are verified against the SHA-256 pinned below AND the
// release's own checksums.sha256 asset, then extracted with the system `tar`
// (bsdtar on Windows 10+ handles .zip; GNU tar on Linux needs xz-utils for .tar.xz).

import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// MediaMTX: https://github.com/bluenviron/mediamtx/releases/tag/v1.23.0
const MEDIAMTX = {
  version: 'v1.23.0',
  base: 'https://github.com/bluenviron/mediamtx/releases/download/v1.23.0',
  assets: {
    'linux-x64': ['mediamtx_v1.23.0_linux_amd64.tar.gz', 'cd82c51ba450f2a495a54e3a2780c63cfe06fc2686ef453171b71759f1c30bbc'],
    'linux-arm64': ['mediamtx_v1.23.0_linux_arm64.tar.gz', '012019f4a4b63f3b6a0fded157ec849b0731e16a650e074ce0111f6769dbb8ef'],
    'win32-x64': ['mediamtx_v1.23.0_windows_amd64.zip', '4bd2a2d5347c9644faa1479aacfb6bd7d376870f4b27a60de829ac8d3c5a1534'],
  },
};

// FFmpeg 8.1.3 static GPL builds. BtbN keeps month-end autobuilds long-term (daily ones are pruned),
// so pin a month-end tag: https://github.com/BtbN/FFmpeg-Builds/releases/tag/autobuild-2026-10-31-12-59
// Not a newer one yet: from 2026-11-10 on libsrt encrypts the two directions differently (Haivision/srt
// #3387), and MediaMTX 1.23.0 doesn't, so such a build can't read an encrypted feed from it ("Decryption
// failed"). `npm run e2e:srt-passphrase` (in CI) says when that works.
const FFMPEG = {
  version: 'n8.1.3-27-g8dca1586f4',
  base: 'https://github.com/BtbN/FFmpeg-Builds/releases/download/autobuild-2026-10-31-12-59',
  assets: {
    'linux-x64': ['ffmpeg-n8.1.3-27-g8dca1586f4-linux64-gpl-8.1.tar.xz', '41e9c565594c390622cf968d82fa4135d9e9a11d06c1515644288cbc844e3380'],
    'linux-arm64': ['ffmpeg-n8.1.3-27-g8dca1586f4-linuxarm64-gpl-8.1.tar.xz', 'a08c0ee6e1c4e02139344b303002dcc7c37cf125d639f1fbd15dabee40fcb525'],
    'win32-x64': ['ffmpeg-n8.1.3-27-g8dca1586f4-win64-gpl-8.1.zip', '401dffcf14c301082e1fc03b0bc876b92ea676bfc521fc56e80a1537d137034f'],
  },
};

// cloudflared (Apache-2.0): https://github.com/cloudflare/cloudflared/releases/tag/2026.12.2. Single
// binaries (a .tgz on macOS). The release has no checksums file, so only the SHA-256 pinned here is
// checked: computed from these release assets when pinning (Linux binary also self-reports its
// checksum: `cloudflared --version` logs "Checksum …"). Its LICENSE (Apache-2.0) is fetched and
// checked too, and installed next to it as cloudflared.LICENSE. Same version as shared/tunnel.ts.
const CLOUDFLARED = {
  version: '2026.12.2',
  base: 'https://github.com/cloudflare/cloudflared/releases/download/2026.12.2',
  assets: {
    'linux-x64': ['cloudflared-linux-amd64', '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2'],
    'linux-arm64': ['cloudflared-linux-arm64', '4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947'],
    'win32-x64': ['cloudflared-windows-amd64.exe', '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'],
    'darwin-x64': ['cloudflared-darwin-amd64.tgz', 'f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97'],
    'darwin-arm64': ['cloudflared-darwin-arm64.tgz', '9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3'],
  },
  license: ['https://raw.githubusercontent.com/cloudflare/cloudflared/2026.12.2/LICENSE', '58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd'],
};

// SRTLA: https://github.com/BELABOX/srtla (AGPL-3.0), built from this exact commit (a git commit id pins
// the content; it is checked after the fetch). Same pin as the Dockerfile's srtla stage and shared/srtla.ts.
const SRTLA = {
  version: '37862da3d0c13b46956efd3f88877053293d97d6',
  repo: 'https://github.com/BELABOX/srtla.git',
};

const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;
const IDLE_TIMEOUT_MS = 60_000;
const DOWNLOAD_TRIES = 3;
const DOWNLOAD_RETRY_PAUSE_MS = 5_000;

function parseArgs(argv) {
  const opts = { os: process.platform, arch: process.arch, dest: path.resolve('tools'), force: false, skipSrtla: false, skipCloudflared: false, srtlaBuilt: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (!v) throw new Error(`Missing value for ${a}`);
      return v;
    };
    if (a === '--os') opts.os = next();
    else if (a === '--arch') opts.arch = next();
    else if (a === '--dest') opts.dest = path.resolve(next());
    else if (a === '--force') opts.force = true;
    else if (a === '--skip-srtla') opts.skipSrtla = true;
    else if (a === '--skip-cloudflared') opts.skipCloudflared = true;
    else if (a === '--srtla-built') opts.srtlaBuilt = next();
    else if (a === '-h' || a === '--help') {
      console.log('Usage: node scripts/setup-tools.mjs [--os linux|win32|darwin] [--arch x64|arm64] [--dest <dir>] [--force] [--skip-srtla [--srtla-built <commit>]] [--skip-cloudflared]');
      process.exit(0);
    } else throw new Error(`Unknown argument: ${a}`);
  }
  if (!['linux', 'win32', 'darwin'].includes(opts.os)) throw new Error(`Unsupported --os ${opts.os}`);
  if (!['x64', 'arm64'].includes(opts.arch)) throw new Error(`Unsupported --arch ${opts.arch}`);
  if (opts.srtlaBuilt !== null) {
    if (!opts.skipSrtla) throw new Error('--srtla-built goes with --skip-srtla (srtla_rec is built elsewhere)');
    if (opts.srtlaBuilt !== SRTLA.version) throw new Error(`--srtla-built ${opts.srtlaBuilt} is not the pinned srtla commit ${SRTLA.version}`);
  }
  return opts;
}

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * Stream a URL to a file, hashing as it goes. Returns the hex SHA-256.
 * A transfer that stalls, times out, loses its connection or gets a 429 or 5xx is tried again
 * (three tries, a pause between them): one stalled download used to fail a whole image build. The
 * file is written anew each time, and the caller checks the hash against the pinned one whatever happened.
 */
async function download(url, file) {
  let last;
  for (let attempt = 1; attempt <= DOWNLOAD_TRIES; attempt++) {
    try {
      return await downloadOnce(url, file);
    } catch (err) {
      last = err;
      const text = err instanceof Error ? err.message : String(err);
      const cause = err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : '';
      const again = attempt < DOWNLOAD_TRIES && /stalled|timed out|fetch failed|terminated|socket|ECONNRESET|ETIMEDOUT|EAI_AGAIN|HTTP (429|5\d\d)/i.test(text + cause);
      if (!again) break;
      console.log(`  ${path.basename(file)}: ${text}; trying again (${attempt + 1} of ${DOWNLOAD_TRIES})`);
      await new Promise((r) => setTimeout(r, DOWNLOAD_RETRY_PAUSE_MS * attempt));
    }
  }
  throw last;
}

async function downloadOnce(url, file) {
  const ctrl = new AbortController();
  const total = setTimeout(() => ctrl.abort(new Error('download timed out')), DOWNLOAD_TIMEOUT_MS);
  let idle = setTimeout(() => ctrl.abort(new Error('download stalled')), IDLE_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'user-agent': 'ctd-relay-setup' } });
    if (!res.ok || !res.body) throw new Error(`GET ${url} -> HTTP ${res.status}`);
    const size = Number(res.headers.get('content-length')) || 0;
    const hash = createHash('sha256');
    let received = 0;
    let lastPct = -1;
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        clearTimeout(idle);
        idle = setTimeout(() => ctrl.abort(new Error('download stalled')), IDLE_TIMEOUT_MS);
        hash.update(chunk);
        received += chunk.length;
        if (size && process.stdout.isTTY) {
          const pct = Math.floor((received / size) * 100);
          if (pct !== lastPct && pct % 5 === 0) {
            lastPct = pct;
            process.stdout.write(`\r  ${path.basename(file)} ${pct}%   `);
          }
        }
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body), meter, createWriteStream(file), { signal: ctrl.signal });
    if (process.stdout.isTTY && size) process.stdout.write('\n');
    return hash.digest('hex');
  } finally {
    clearTimeout(total);
    clearTimeout(idle);
  }
}

async function fetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000), headers: { 'user-agent': 'ctd-relay-setup' } });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return res.text();
}

/** Look up `name` in a `<sha256>  <file>` checksums listing. */
function checksumFor(listing, name) {
  for (const line of listing.split(/\r?\n/)) {
    const m = /^([0-9a-f]{64})\s+\*?(.+?)\s*$/i.exec(line.trim());
    if (m && m[2] === name) return m[1].toLowerCase();
  }
  return null;
}

function tarBinary() {
  if (process.platform === 'win32') {
    // Prefer Windows' bsdtar: Git's GNU tar can't read .zip and treats "C:" as a remote host.
    const sys = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');
    return sys;
  }
  return 'tar';
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'inherit', 'pipe'], ...opts });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} ${args.join(' ')} exited with ${code}: ${stderr.trim().slice(-500)}`));
    });
  });
}

/** stdout of a command (for `git rev-parse`). */
function output(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], ...opts });
    let out = '';
    child.stdout.on('data', (d) => (out += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`${cmd} exited with ${code}`))));
  });
}

/** Is a command on PATH (and runnable)? */
async function hasCommand(cmd, args = ['--version']) {
  try {
    await output(cmd, args);
    return true;
  } catch {
    return false;
  }
}

/**
 * Build srtla_rec + srtla_send at the pinned commit (Linux only: it uses epoll; native arch only: no
 * cross compiler). Never fails setup: returns a reason when it skips.
 */
async function buildSrtla(opts) {
  if (opts.os !== 'linux' || process.platform !== 'linux') return 'SRTLA builds on Linux only (the Docker image has it)';
  if (opts.arch !== process.arch) return `cannot cross-compile SRTLA for ${opts.arch} on ${process.arch} (the Docker image builds it per architecture)`;
  const missing = [];
  if (!(await hasCommand('cc'))) missing.push('a C compiler (cc)');
  if (!(await hasCommand('make'))) missing.push('make');
  if (!(await hasCommand('git'))) missing.push('git');
  if (missing.length) return `${missing.join(', ')} not found (Debian/Ubuntu: apt install build-essential git)`;
  const work = path.join(opts.dest, `.tmp-srtla-${randomBytes(4).toString('hex')}`);
  await fs.mkdir(work, { recursive: true });
  try {
    console.log(`srtla ${SRTLA.version.slice(0, 7)}: fetching ${SRTLA.repo}`);
    await run('git', ['init', '-q'], { cwd: work });
    await run('git', ['fetch', '-q', '--depth', '1', SRTLA.repo, SRTLA.version], { cwd: work });
    await run('git', ['-c', 'advice.detachedHead=false', 'checkout', '-q', 'FETCH_HEAD'], { cwd: work });
    const head = await output('git', ['rev-parse', 'HEAD'], { cwd: work });
    if (head !== SRTLA.version) throw new Error(`srtla: fetched ${head}, expected ${SRTLA.version}`);
    console.log('srtla: commit OK, building (make)');
    // VERSION on the command line: the Makefile would otherwise ask git for it.
    await run('make', ['srtla_rec', 'srtla_send', `VERSION=${SRTLA.version.slice(0, 7)}`], { cwd: work });
    for (const file of ['srtla_rec', 'srtla_send']) {
      const dst = path.join(opts.dest, file);
      await fs.rm(dst, { force: true });
      await fs.copyFile(path.join(work, file), dst);
      await fs.chmod(dst, 0o755);
    }
    return null;
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

async function extract(archive, outDir) {
  await fs.mkdir(outDir, { recursive: true });
  const flags = archive.endsWith('.tar.xz') && process.platform !== 'win32' ? '-xJf' : archive.endsWith('.tar.gz') && process.platform !== 'win32' ? '-xzf' : '-xf';
  try {
    await run(tarBinary(), [flags, archive, '-C', outDir]);
  } catch (err) {
    if (archive.endsWith('.tar.xz')) throw new Error(`${err.message}\n(.tar.xz extraction needs xz-utils installed)`);
    throw err;
  }
}

/** Find a file by exact basename anywhere under dir. */
async function findFile(dir, name) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const hit = await findFile(p, name);
      if (hit) return hit;
    } else if (entry.name === name) return p;
  }
  return null;
}

async function install(pkg, label, key, opts, files) {
  const asset = pkg.assets[key];
  if (!asset) throw new Error(`${label}: no pinned build for ${key}`);
  const [name, pinned] = asset;
  const work = path.join(opts.dest, `.tmp-${label}-${randomBytes(4).toString('hex')}`);
  await fs.mkdir(work, { recursive: true });
  try {
    console.log(`${label} ${pkg.version}: downloading ${name}`);
    const archive = path.join(work, name);
    const [actual, listing] = await Promise.all([download(`${pkg.base}/${name}`, archive), fetchText(`${pkg.base}/checksums.sha256`)]);
    const published = checksumFor(listing, name);
    if (!published) throw new Error(`${label}: ${name} not listed in the release checksums.sha256`);
    if (actual !== pinned || actual !== published) {
      throw new Error(`${label}: SHA-256 mismatch for ${name}\n  got       ${actual}\n  pinned    ${pinned}\n  published ${published}`);
    }
    console.log(`${label}: checksum OK, extracting`);
    const out = path.join(work, 'x');
    await extract(archive, out);
    for (const file of files) {
      const src = await findFile(out, file);
      if (!src) throw new Error(`${label}: ${file} not found in ${name}`);
      const dst = path.join(opts.dest, file);
      await fs.rm(dst, { force: true });
      await fs.copyFile(src, dst);
      if (opts.os !== 'win32') await fs.chmod(dst, 0o755);
    }
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

/** cloudflared: download, check the pinned SHA-256, unpack the macOS .tgz, install with its LICENSE. */
async function installCloudflared(opts) {
  const key = `${opts.os}-${opts.arch}`;
  const asset = CLOUDFLARED.assets[key];
  if (!asset) throw new Error(`cloudflared: no pinned build for ${key}`);
  const [name, pinned] = asset;
  const exe = opts.os === 'win32' ? '.exe' : '';
  const work = path.join(opts.dest, `.tmp-cloudflared-${randomBytes(4).toString('hex')}`);
  await fs.mkdir(work, { recursive: true });
  try {
    console.log(`cloudflared ${CLOUDFLARED.version}: downloading ${name}`);
    const file = path.join(work, name);
    const actual = await download(`${CLOUDFLARED.base}/${name}`, file);
    if (actual !== pinned) throw new Error(`cloudflared: SHA-256 mismatch for ${name}\n  got    ${actual}\n  pinned ${pinned}`);
    const [licenseUrl, licensePinned] = CLOUDFLARED.license;
    const licenseFile = path.join(work, 'LICENSE');
    const licenseHash = await download(licenseUrl, licenseFile);
    if (licenseHash !== licensePinned) throw new Error(`cloudflared: SHA-256 mismatch for its LICENSE\n  got    ${licenseHash}\n  pinned ${licensePinned}`);
    console.log('cloudflared: checksum OK');
    let src = file;
    if (name.endsWith('.tgz')) {
      const out = path.join(work, 'x');
      await fs.mkdir(out, { recursive: true });
      await run(tarBinary(), ['-xzf', file, '-C', out]);
      src = await findFile(out, 'cloudflared');
      if (!src) throw new Error(`cloudflared: not found in ${name}`);
    }
    const dst = path.join(opts.dest, `cloudflared${exe}`);
    await fs.rm(dst, { force: true });
    await fs.copyFile(src, dst);
    if (opts.os !== 'win32') await fs.chmod(dst, 0o755);
    await fs.copyFile(licenseFile, path.join(opts.dest, 'cloudflared.LICENSE'));
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.os === 'darwin') {
    console.log('macOS: no pinned static builds of MediaMTX and FFmpeg. Install them with Homebrew instead:\n  brew install ffmpeg mediamtx\nthen set MEDIAMTX_BIN / FFMPEG_BIN (or symlink them into ./tools).');
    if (!opts.skipCloudflared) {
      await fs.mkdir(opts.dest, { recursive: true });
      await installCloudflared(opts);
      console.log(`cloudflared ready in ${opts.dest}`);
    }
    return;
  }
  const key = `${opts.os}-${opts.arch}`;
  if (!MEDIAMTX.assets[key] || !FFMPEG.assets[key]) {
    throw new Error(`No pinned builds for ${key}. Supported: ${Object.keys(MEDIAMTX.assets).join(', ')}`);
  }
  const exe = opts.os === 'win32' ? '.exe' : '';
  const mediamtxFiles = [`mediamtx${exe}`];
  const ffmpegFiles = [`ffmpeg${exe}`, `ffprobe${exe}`];
  await fs.mkdir(opts.dest, { recursive: true });

  const versionsFile = path.join(opts.dest, 'versions.json');
  const want = { mediamtx: MEDIAMTX.version, ffmpeg: FFMPEG.version, os: opts.os, arch: opts.arch };
  let have = {};
  try {
    have = JSON.parse(await fs.readFile(versionsFile, 'utf8'));
  } catch {
    // first run
  }
  const present = async (files) => (await Promise.all(files.map((f) => exists(path.join(opts.dest, f))))).every(Boolean);
  const sameTarget = have.os === want.os && have.arch === want.arch;
  const needMediamtx = opts.force || !sameTarget || have.mediamtx !== want.mediamtx || !(await present(mediamtxFiles));
  const needFfmpeg = opts.force || !sameTarget || have.ffmpeg !== want.ffmpeg || !(await present(ffmpegFiles));

  // Record progress after each tool so a failed second download doesn't redo the first.
  const record = {
    os: want.os,
    arch: want.arch,
    mediamtx: sameTarget ? (have.mediamtx ?? null) : null,
    ffmpeg: sameTarget ? (have.ffmpeg ?? null) : null,
    srtla: sameTarget ? (have.srtla ?? null) : null,
    cloudflared: sameTarget ? (have.cloudflared ?? null) : null,
  };
  const save = () => fs.writeFile(versionsFile, `${JSON.stringify(record, null, 2)}\n`);

  if (needMediamtx) {
    await install(MEDIAMTX, 'mediamtx', key, opts, mediamtxFiles);
    record.mediamtx = MEDIAMTX.version;
    await save();
  } else console.log(`mediamtx ${MEDIAMTX.version}: up to date`);
  if (needFfmpeg) {
    await install(FFMPEG, 'ffmpeg', key, opts, ffmpegFiles);
    record.ffmpeg = FFMPEG.version;
    await save();
  } else console.log(`ffmpeg ${FFMPEG.version}: up to date`);

  if (!opts.skipCloudflared) {
    const files = [`cloudflared${exe}`, 'cloudflared.LICENSE'];
    if (!opts.force && sameTarget && have.cloudflared === CLOUDFLARED.version && (await present(files))) {
      console.log(`cloudflared ${CLOUDFLARED.version}: up to date`);
    } else {
      await installCloudflared(opts);
      record.cloudflared = CLOUDFLARED.version;
      await save();
    }
  }

  // The Dockerfile builds srtla_rec in its own stage (target architecture) and says so here.
  if (opts.srtlaBuilt) record.srtla = opts.srtlaBuilt;

  if (!opts.skipSrtla) {
    const srtlaFiles = ['srtla_rec', 'srtla_send'];
    if (!opts.force && sameTarget && have.srtla === SRTLA.version && (await present(srtlaFiles))) {
      console.log(`srtla ${SRTLA.version.slice(0, 7)}: up to date`);
    } else {
      try {
        const skipped = await buildSrtla(opts);
        if (skipped) console.log(`srtla: skipped, ${skipped}. SRTLA (bonded SRT, docs/SRTLA.md) stays off; everything else works.`);
        else {
          record.srtla = SRTLA.version;
          await save();
        }
      } catch (err) {
        console.log(`srtla: build failed (${err instanceof Error ? err.message : String(err)}). SRTLA stays off; everything else works.`);
      }
    }
  }

  await save();
  console.log(`Tools ready in ${opts.dest}`);
}

main().catch((err) => {
  console.error(`setup-tools failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
