import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { startSettings } from './overlay-start.js';

const CLOCK = 'com.ctd.text-clock';

describe('what a new overlay starts with', () => {
  it('the clock: the time of day where the person is', () => {
    expect(startSettings(CLOCK, 'America/New_York')).toEqual({ mode: 'time', timezone: 'America/New_York' });
    expect(startSettings(CLOCK, 'Etc/GMT+5')).toEqual({ mode: 'time', timezone: 'Etc/GMT+5' });
  });

  it("no zone, or none there is: this server's time", () => {
    for (const zone of [undefined, '', 'Mars/Olympus', 'America/New York', '<b>', `UTC${' '.repeat(3)}`, 'A'.repeat(65)]) expect(startSettings(CLOCK, zone), String(zone)).toEqual({ mode: 'time' });
  });

  it('any other template: its own settings', () => {
    expect(startSettings('com.dprtmnt.chat', 'America/New_York')).toEqual({});
  });

  it('the clock that comes with the overlays has these settings, and shows nothing with its own', () => {
    const file = path.resolve(process.cwd(), '..', 'overlay', 'templates', 'text-clock', 'template.json');
    const template = JSON.parse(fs.readFileSync(file, 'utf8')) as { id: string; definitions: { settings: { properties: Record<string, { default?: unknown; enum?: string[]; pattern?: string }> } } };
    const { mode, targetTime, line1, timezone } = template.definitions.settings.properties;
    expect(template.id).toBe(CLOCK);
    expect([mode!.default, targetTime!.default, line1!.default]).toEqual(['countdown', undefined, '']);
    expect(mode!.enum).toContain('time');
    expect('America/Argentina/Buenos_Aires').toMatch(new RegExp(timezone!.pattern!));
  });
});
