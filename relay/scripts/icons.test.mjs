// Tests for scripts/icons.mjs (rounded, ico).
// Run: npx vitest run --project server scripts/icons.test.mjs 2>&1 | tail -15

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ico, rounded } from './icons.mjs';

const RELAY = path.dirname(fileURLToPath(import.meta.url));
const ICONS = path.join(RELAY, '..', 'web', 'icons');
const PUBLIC = path.join(RELAY, '..', 'web', 'public');

describe('rounded', () => {
  it('puts rx="228" on the background square of relay-pro.svg', () => {
    const svg = fs.readFileSync(path.join(ICONS, 'relay-pro.svg'), 'utf8');
    const result = rounded(svg);
    expect(result).toContain('rx="228"');
    expect(svg).not.toContain('rx="228"');
  });

  it('puts rx="228" on the background square of relay-max.svg', () => {
    const svg = fs.readFileSync(path.join(ICONS, 'relay-max.svg'), 'utf8');
    const result = rounded(svg);
    expect(result).toContain('rx="228"');
    expect(svg).not.toContain('rx="228"');
  });

  it('changes nothing else on relay-pro.svg', () => {
    const svg = fs.readFileSync(path.join(ICONS, 'relay-pro.svg'), 'utf8');
    const result = rounded(svg);
    const square = '<rect width="1024" height="1024" fill="url(#bg)"/>';
    expect(result).toEqual(svg.replace(square, '<rect width="1024" height="1024" rx="228" fill="url(#bg)"/>'));
  });

  it('throws for an svg without the square', () => {
    expect(() => rounded('<svg></svg>')).toThrow('the drawing has no background square to round');
  });

  it('throws for an svg with the square twice', () => {
    const svg = '<svg><rect width="1024" height="1024" fill="url(#bg)"/><rect width="1024" height="1024" fill="url(#bg)"/></svg>';
    expect(() => rounded(svg)).toThrow('the drawing has no background square to round');
  });
});

describe('ico', () => {
  it('bytes 0-1 are 0', () => {
    const buf = ico([
      { size: 32, png: Buffer.from('aa') },
      { size: 48, png: Buffer.from('bbb') },
    ]);
    expect(buf.readUInt16LE(0)).toBe(0);
  });

  it('readUInt16LE(2) is 1', () => {
    const buf = ico([
      { size: 32, png: Buffer.from('aa') },
      { size: 48, png: Buffer.from('bbb') },
    ]);
    expect(buf.readUInt16LE(2)).toBe(1);
  });

  it('readUInt16LE(4) is 2', () => {
    const buf = ico([
      { size: 32, png: Buffer.from('aa') },
      { size: 48, png: Buffer.from('bbb') },
    ]);
    expect(buf.readUInt16LE(4)).toBe(2);
  });

  it('first entry width byte at offset 6 is 32', () => {
    const buf = ico([
      { size: 32, png: Buffer.from('aa') },
      { size: 48, png: Buffer.from('bbb') },
    ]);
    expect(buf.readUInt8(6)).toBe(32);
    expect(buf.readUInt8(7)).toBe(32);
  });

  it('second entry width byte at offset 22 is 48', () => {
    const buf = ico([
      { size: 32, png: Buffer.from('aa') },
      { size: 48, png: Buffer.from('bbb') },
    ]);
    expect(buf.readUInt8(22)).toBe(48);
    expect(buf.readUInt8(23)).toBe(48);
  });

  it('each entry\'s length and offset point at that image\'s own bytes', () => {
    const images = [
      { size: 32, png: Buffer.from('aa') },
      { size: 48, png: Buffer.from('bbb') },
    ];
    const buf = ico(images);
    // head = 6 + 16*2 = 38
    // An entry is 16 bytes: width, height, colours, reserved, planes (2), bits (2), length (4), offset (4)
    // For entry 0 (at byte 6): length at 6+8=14, offset at 6+12=18
    // For entry 1 (at byte 22): length at 22+8=30, offset at 22+12=34
    expect(buf.readUInt32LE(18)).toBe(38);
    expect(buf.readUInt32LE(34)).toBe(38 + images[0].png.length);
    expect(buf.readUInt32LE(14)).toBe(images[0].png.length);
    expect(buf.readUInt32LE(30)).toBe(images[1].png.length);
  });

  it('total length is the header, the entries and the images', () => {
    const buf = ico([
      { size: 32, png: Buffer.from('aa') },
      { size: 48, png: Buffer.from('bbb') },
    ]);
    // head = 6 + 16*2 = 38 = 6 + 32
    // data = 2 + 3 = 5
    // total = 38 + 5 = 43
    expect(buf.length).toBe(43);
  });
});

describe('favicon.ico files', () => {
  it('relay/web/public/favicon.ico starts with the ICO header and holds 2 PNG images', () => {
    const buf = fs.readFileSync(path.join(PUBLIC, 'favicon.ico'));
    // Header: reserved(0), type(1), count(2+)
    expect(buf.readUInt16LE(0)).toBe(0);
    expect(buf.readUInt16LE(2)).toBe(1); // ICO type
    const count = buf.readUInt16LE(4);
    expect(count).toBeGreaterThanOrEqual(2);
    // Each entry must start with PNG signature
    for (let i = 0; i < count; i++) {
      const at = 6 + 16 * i;
      const imgLen = buf.readUInt32LE(at + 8);
      const imgOffset = buf.readUInt32LE(at + 12);
      expect(buf.readUInt32LE(imgOffset)).toBe(0x474e5089); // PNG signature 89 50 4e 47
    }
  });

  it('relay/web/public/max/favicon.ico starts with the ICO header and holds 2 PNG images', () => {
    const buf = fs.readFileSync(path.join(PUBLIC, 'max', 'favicon.ico'));
    expect(buf.readUInt16LE(0)).toBe(0);
    expect(buf.readUInt16LE(2)).toBe(1);
    const count = buf.readUInt16LE(4);
    expect(count).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < count; i++) {
      const at = 6 + 16 * i;
      const imgLen = buf.readUInt32LE(at + 8);
      const imgOffset = buf.readUInt32LE(at + 12);
      expect(buf.readUInt32LE(imgOffset)).toBe(0x474e5089); // PNG signature 89 50 4e 47
    }
  });
});
