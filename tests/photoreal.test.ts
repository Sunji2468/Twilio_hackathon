import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHARLOTTE_HOME, resolveMapsKey } from '../src/photoreal/config';
import { classifyGoogleCode, classifyLoadError, googleErrorCode, MapLoadError, watchGoogleErrors } from '../src/photoreal/loader';

describe('Google Maps key resolution', () => {
  it.each([
    [{}, false], [{ VITE_GOOGLE_MAPS_API_KEY: '' }, false], [{ VITE_GOOGLE_MAPS_API_KEY: '   ' }, false],
    [{ VITE_GOOGLE_MAPS_API_KEY: 'YOUR_API_KEY' }, false], [{ VITE_GOOGLE_MAPS_API_KEY: 'your-key-here' }, false],
    [{ VITE_GOOGLE_MAPS_API_KEY: '<key>' }, false], [{ VITE_GOOGLE_MAPS_API_KEY: 42 }, false],
  ])('treats %j as missing', (env, ok) => { expect(resolveMapsKey(env).ok).toBe(ok); });
  it('accepts a real-looking key and trims whitespace and quotes', () => {
    expect(resolveMapsKey({ VITE_GOOGLE_MAPS_API_KEY: '  "AIzaTestTestTest1234567890abcdefghij"  ' })).toEqual({ ok: true, key: 'AIzaTestTestTest1234567890abcdefghij' });
  });
});

describe('load error classification', () => {
  it('keeps typed errors', () => { expect(classifyLoadError(new MapLoadError('timeout', 'x')).kind).toBe('timeout'); });
  it('detects key and referrer problems', () => {
    for (const m of ['RefererNotAllowedMapError', 'InvalidKeyMapError', 'ApiNotActivatedMapError', 'Invalid API key']) expect(classifyLoadError(new Error(m)).kind).toBe('auth');
  });
  it('treats other failures as network', () => { expect(classifyLoadError(new Error('The Google Maps JavaScript API could not load.')).kind).toBe('network'); });
});

describe('Google console error codes (Map3DElement reports key problems only this way)', () => {
  it('extracts documented codes', () => {
    expect(googleErrorCode('Google Maps JavaScript API error: InvalidKeyMapError\nhttps://developers.google.com/...')).toBe('InvalidKeyMapError');
    expect(googleErrorCode('Google Maps JavaScript API error: RefererNotAllowedMapError')).toBe('RefererNotAllowedMapError');
    expect(googleErrorCode('THREE.WebGLRenderer: context lost')).toBeNull();
  });
  it('maps quota separately from key problems', () => {
    expect(classifyGoogleCode('OverQuotaMapError')).toBe('quota');
    for (const c of ['InvalidKeyMapError', 'ApiNotActivatedMapError', 'RefererNotAllowedMapError', 'ExpiredKeyMapError']) expect(classifyGoogleCode(c)).toBe('auth');
  });
  it('passes console messages through and restores console.error', () => {
    const seen: string[] = [], logged: unknown[][] = [];
    const original = console.error; console.error = (...a: unknown[]) => { logged.push(a); };
    const base = console.error;
    const restore = watchGoogleErrors((c) => seen.push(c));
    console.error('Google Maps JavaScript API error: InvalidKeyMapError'); console.error('unrelated', 1);
    restore();
    expect(seen).toEqual(['InvalidKeyMapError']); expect(logged).toHaveLength(2); expect(console.error).toBe(base);
    console.error = original;
  });
});

describe('configuration hygiene', () => {
  it('centres on Charlotte with an angled aerial camera', () => {
    expect(CHARLOTTE_HOME.center.lat).toBeCloseTo(35.227, 2); expect(CHARLOTTE_HOME.center.lng).toBeCloseTo(-80.843, 2);
    expect(CHARLOTTE_HOME.tilt).toBeGreaterThanOrEqual(45); expect(CHARLOTTE_HOME.tilt).toBeLessThan(80);
  });
  it('ships an empty key placeholder and ignores local env files', () => {
    expect(fs.readFileSync('.env.example', 'utf8')).toMatch(/^VITE_GOOGLE_MAPS_API_KEY=$/m);
    const ignore = fs.readFileSync('.gitignore', 'utf8');
    expect(ignore).toMatch(/^\.env$/m); expect(ignore).toMatch(/^\.env\.local$/m); expect(ignore).toMatch(/^\.env\.\*\.local$/m);
  });
  it('contains no hardcoded Google API key in source', () => {
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? files(`${dir}/${d.name}`) : [`${dir}/${d.name}`]);
    for (const f of [...files('src'), ...files('server'), 'index.html', '.env.example']) expect(fs.readFileSync(f, 'utf8')).not.toMatch(/AIza[0-9A-Za-z_-]{35}/);
  });
});
