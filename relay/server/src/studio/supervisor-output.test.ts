// The supervisor's bounded reading of a child's output (supervisor.ts: followBounded,
// createLineBudget, the `outputLimits` option). CTD OBS runs with it (obs.ts); the Studio does not,
// and without the option every line is forwarded exactly as before. Proved here: a line of any
// length costs at most maxLineBytes; a flood is forwarded up to the budget, then counted and let go
// without being split or decoded; and for ordinary output both ways of reading give the same lines.

import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { OBS_OUTPUT_LIMITS } from './obs.js';
import { createLineBudget, createStudioSupervisor, DEFAULT_STOP_TIMEOUT_MS, followBounded, type ChildOutputLimits, type StudioSupervisorOptions } from './supervisor.js';
import { waitFor } from './test-helpers.js';

const tick = () => new Promise((r) => setImmediate(r));

function bounded(limits: ChildOutputLimits, clock = { t: 1_000_000 }) {
  const stream = new PassThrough();
  const lines: string[] = [];
  const reports: number[] = [];
  const budget = createLineBudget(limits.maxLinesPerSecond, (bytes) => reports.push(bytes), () => clock.t);
  followBounded(stream, limits, budget, (line) => lines.push(line));
  return { stream, lines, reports, budget, clock };
}

describe('followBounded', () => {
  it('lines across chunks, CRLF, an empty line, a last line without an end, a character split between chunks', async () => {
    const { stream, lines } = bounded({ maxLineBytes: 1024, maxLinesPerSecond: 1000 });
    const euro = Buffer.from('€');
    stream.write('one\ntw');
    stream.write('o\r\n\nthr');
    stream.write(Buffer.concat([Buffer.from('ee '), euro.subarray(0, 1)]));
    stream.write(Buffer.concat([euro.subarray(1), Buffer.from('\nlast')]));
    stream.end();
    await tick();
    expect(lines).toEqual(['one', 'two', '', 'three €', 'last']);
  });

  it('ordinary output: the same lines as the unbounded reader the Studio keeps', async () => {
    const text = ['{"level":"info","msg":"starting","component":"obs"}', 'plain text', '', '  indented', 'tab\there', 'ünïcödé ✓', 'x'.repeat(5000), 'crlf line\r', 'end'].join('\n') + '\n';
    const viaReadline: string[] = [];
    const a = new PassThrough();
    readline.createInterface({ input: a, crlfDelay: Infinity }).on('line', (l) => viaReadline.push(l));
    const b = bounded({ maxLineBytes: 8192, maxLinesPerSecond: 1000 });
    // Cut into chunks at awkward places, the same for both.
    const bytes = Buffer.from(text);
    for (let i = 0; i < bytes.length; i += 7) {
      a.write(bytes.subarray(i, i + 7));
      b.stream.write(bytes.subarray(i, i + 7));
    }
    a.end();
    b.stream.end();
    await waitFor(() => viaReadline.length === 9, 2000, 'readline to finish');
    await tick();
    expect(b.lines).toEqual(viaReadline);
  });

  it('a line without an end: 64 MiB of it costs maxLineBytes, and it is handed on cut once it ends', async () => {
    const { stream, lines } = bounded({ maxLineBytes: 8192, maxLinesPerSecond: 1000 });
    const chunk = Buffer.alloc(64 * 1024, 0x61);
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < 1024; i++) {
      stream.write(chunk);
      if (i % 64 === 0) await tick();
    }
    await tick();
    expect(lines).toEqual([]); // still one line, still not ended
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(32 * 1024 * 1024); // not the 64 MiB that went by
    stream.write('\nnext line\n');
    await tick();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(`${'a'.repeat(8192)}…`);
    expect(lines[1]).toBe('next line');
  });

  it('a line is cut by its bytes, in the middle of a character too, without a broken string', async () => {
    const { stream, lines } = bounded({ maxLineBytes: 10, maxLinesPerSecond: 1000 });
    stream.write('€€€€€€\nshort\n'); // 18 bytes, cut inside the fourth €
    await tick();
    expect(lines[0]).toMatch(/^€€€.?…$/);
    expect(Buffer.byteLength(lines[0]!)).toBeLessThanOrEqual(10 + 3 + 3);
    expect(lines[1]).toBe('short');
  });

  it('a flood: the budget is forwarded, the rest counted in bytes and not split; the next second lines flow again', async () => {
    const { stream, lines, reports, budget, clock } = bounded({ maxLineBytes: 8192, maxLinesPerSecond: 500 });
    const line = `${'flood '.repeat(16)}\n`; // 97 bytes
    const block = Buffer.from(line.repeat(2000));
    for (let i = 0; i < 100; i++) stream.write(block); // 200 000 lines, 19.4 MB
    stream.write('cut off in the middle of a li');
    await tick();
    expect(lines).toHaveLength(500);
    expect(new Set(lines)).toEqual(new Set([line.slice(0, -1)]));

    // The next second: the line that began while nothing was forwarded is not handed on in part.
    clock.t += 1000;
    stream.write('ne\nwhole line\n');
    await tick();
    expect(lines).toHaveLength(501);
    expect(lines[500]).toBe('whole line');

    budget.close();
    const dropped = reports.reduce((a, b) => a + b, 0);
    expect(dropped).toBe(block.length * 100 - 500 * line.length + 'cut off in the middle of a li'.length);
  });

  it('the flood is reported at most once a second, by itself', async () => {
    const reports: number[] = [];
    const budget = createLineBudget(2, (bytes) => reports.push(bytes));
    expect([budget.take(), budget.take(), budget.take()]).toEqual([true, true, false]);
    expect(budget.exhausted()).toBe(true);
    for (let i = 0; i < 1000; i++) budget.drop(10);
    expect(reports).toEqual([]);
    await waitFor(() => reports.length === 1, 3000, 'the report');
    expect(reports).toEqual([10_000]);
    expect(budget.exhausted()).toBe(false); // a new second
    budget.close();
    expect(reports).toHaveLength(1);
  });

  it('a throwing logger never reaches the stream', async () => {
    const stream = new PassThrough();
    const budget = createLineBudget(1, () => {
      throw new Error('log closed');
    });
    followBounded(stream, { maxLineBytes: 10, maxLinesPerSecond: 1 }, budget, () => {});
    stream.write('a\nb\nc\n');
    await tick();
    expect(() => budget.close()).not.toThrow();
  });
});

interface Line {
  level: string;
  obj: Record<string, unknown>;
  msg: string;
}

function supervised(opts: Partial<StudioSupervisorOptions>) {
  const lines: Line[] = [];
  const at = (level: string) => (obj: unknown, msg?: string) => {
    lines.push(typeof obj === 'string' ? { level, obj: {}, msg: obj } : { level, obj: obj as Record<string, unknown>, msg: msg ?? '' });
  };
  const child = Object.assign(new EventEmitter(), { pid: 82_000, stdout: new PassThrough(), stderr: new PassThrough() });
  Object.assign(child, {
    kill: () => {
      setImmediate(() => {
        child.stdout.end();
        child.stderr.end();
        child.emit('exit', 0, null);
      });
      return true;
    },
  });
  const sup = createStudioSupervisor({
    enabled: true,
    command: 'child',
    args: [],
    env: () => ({}),
    port: 1,
    log: { info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') } as unknown as StudioSupervisorOptions['log'],
    ready: async () => true,
    readyIntervalMs: 5,
    spawn: () => child as unknown as ChildProcess,
    ...opts,
  });
  const fromChild = () => lines.filter((l) => l.obj.stream === 'stdout' || l.obj.stream === 'stderr' || l.obj.component === 'child');
  return { sup, child, lines, fromChild };
}

describe('the supervisor and its child\'s output', () => {
  it('without limits (the Studio): every line is forwarded, and it stops after 10 s as it always did', async () => {
    const { sup, child, fromChild } = supervised({});
    sup.start();
    for (let i = 0; i < 3000; i++) child.stdout.write(`line ${i}\n`);
    child.stderr.write(`${JSON.stringify({ level: 'warn', msg: 'json line', component: 'child' })}\n`);
    await waitFor(() => fromChild().length === 3001, 5000, 'every line');
    expect(fromChild()[0]).toEqual({ level: 'info', obj: { stream: 'stdout' }, msg: 'line 0' });
    expect(fromChild()[2999]).toMatchObject({ msg: 'line 2999' });
    expect(fromChild()[3000]).toEqual({ level: 'warn', obj: { component: 'child' }, msg: 'json line' });
    expect(DEFAULT_STOP_TIMEOUT_MS).toBe(10_000);
    await sup.stop();
  });

  it('with limits (CTD OBS): a flood on both streams is logged up to the limit, then one line says how much was not', async () => {
    const { sup, child, lines, fromChild } = supervised({ name: 'CTD OBS', outputLimits: { maxLineBytes: 8192, maxLinesPerSecond: 100 } });
    sup.start();
    const block = Buffer.from('a line of the flood\n'.repeat(5000));
    for (let i = 0; i < 20; i++) {
      child.stdout.write(block);
      child.stderr.write(block);
    }
    child.stdout.write(Buffer.alloc(4 * 1024 * 1024, 0x62)); // and a line without an end
    await tick();
    await tick();
    expect(fromChild().length).toBeLessThanOrEqual(100);
    expect(fromChild().length).toBeGreaterThan(0);
    await sup.stop(); // the exit reports what was not logged
    const report = lines.filter((l) => l.level === 'warn' && typeof l.obj.droppedBytes === 'number');
    expect(report.length).toBeGreaterThanOrEqual(1);
    expect(report[0]!.msg).toMatch(/^CTD OBS writes more than Relay logs \(100 lines a second\): \d+ bytes of its output were not logged$/);
    const dropped = report.reduce((n, l) => n + (l.obj.droppedBytes as number), 0);
    expect(dropped).toBeGreaterThan(block.length * 39);
    expect(fromChild().length).toBeLessThanOrEqual(100);
  });

  it('CTD OBS\'s limits: 8 KiB of a line (what the log keeps of one) and 500 lines a second', () => {
    expect(OBS_OUTPUT_LIMITS).toEqual({ maxLineBytes: 8192, maxLinesPerSecond: 500 });
  });
});
