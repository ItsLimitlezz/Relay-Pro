import { describe, expect, it } from 'vitest';
import { studioLevelOf, studioUpstreamPath } from './v1-studio.js';

describe('studioLevelOf', () => {
  it('returns null with no scopes', () => {
    expect(studioLevelOf([])).toBeNull();
  });

  it('returns null with only status:read', () => {
    expect(studioLevelOf(['status:read'])).toBeNull();
  });

  it('returns read with studio:read', () => {
    expect(studioLevelOf(['studio:read'])).toBe('read');
  });

  it('returns write with studio:write', () => {
    expect(studioLevelOf(['studio:write'])).toBe('write');
  });

  it('returns admin with studio:read and studio:admin', () => {
    expect(studioLevelOf(['studio:read', 'studio:admin'])).toBe('admin');
  });

  it('returns write with studio:read and studio:write', () => {
    expect(studioLevelOf(['studio:read', 'studio:write'])).toBe('write');
  });
});

describe('studioUpstreamPath', () => {
  it.each([
    ['/api/v1/studio/overlays', '/api/v1/overlays'],
    ['/api/v1/studio/overlays?limit=5&cursor=a', '/api/v1/overlays?limit=5&cursor=a'],
    ['/api/v1/studio/shows/abc/cues', '/api/v1/shows/abc/cues'],
    ['/api/v1/studio/a/../overlays', '/api/v1/overlays'],
    // A token in the address stays with Relay.
    ['/api/v1/studio/overlays?access_token=ctd_pat_x', '/api/v1/overlays'],
    ['/api/v1/studio/overlays?limit=5&%61ccess_token=ctd_pat_x', '/api/v1/overlays?limit=5'],
  ])(
    '%s → %s',
    (rawUrl, expected) => {
      expect(studioUpstreamPath(rawUrl, '/api/v1')).toBe(expected);
    },
  );

  it.each([
    '/api/v1/studio/',
    '/api/v1/studio',
    '/api/v1/status',
    '/api/v1/studio/users',
    '/api/v1/studio/users/1',
    '/api/v1/studio/tokens',
    '/api/v1/studio/auth/session',
    '/api/v1/studio/setup',
    '/api/v1/studio/openapi.json',
    '/api/v1/studio/%75sers',
    '/api/v1/studio/x/../users',
    '/api/v1/studio/x/%2e%2e/users',
    '/api/v1/studio/../status',
    '/api/v1/studio/%zz',
    '//evil.example/api/v1/studio/overlays',
  ])(
    '%s: not one a token may ask for',
    (rawUrl) => {
      expect(studioUpstreamPath(rawUrl, '/api/v1')).toBeNull();
    },
  );
});
