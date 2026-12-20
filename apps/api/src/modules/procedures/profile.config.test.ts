import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { credentialAad, loadProfileSecrets } from './profile.config.js';

const key = (id: string) => `${id}:${randomBytes(32).toString('base64')}`;

describe('PROFILE_SECRET_KEYS', () => {
  it('production refuses to start without the keys, with a clear message', () => {
    expect(() => loadProfileSecrets({ NODE_ENV: 'production' })).toThrow(
      /PROFILE_SECRET_KEYS is required in production/,
    );
  });

  it('a malformed keyring refuses to start everywhere', () => {
    expect(() =>
      loadProfileSecrets({ NODE_ENV: 'production', PROFILE_SECRET_KEYS: 'k1:short' }),
    ).toThrow(/32 bytes/);
    expect(() => loadProfileSecrets({ NODE_ENV: 'test', PROFILE_SECRET_KEYS: 'bad' })).toThrow();
  });

  it('seals with the first key and opens with any listed key; the aad binds the row', () => {
    const old = key('old');
    const before = loadProfileSecrets({ NODE_ENV: 'production', PROFILE_SECRET_KEYS: old });
    const blob = before.seal('s3cret!', credentialAad('org', 'cred'));
    expect(blob).not.toContain('s3cret!');
    const rotated = loadProfileSecrets({
      NODE_ENV: 'production',
      PROFILE_SECRET_KEYS: `${key('new')},${old}`,
    });
    expect(rotated.activeKeyId).toBe('new');
    expect(rotated.open(blob, credentialAad('org', 'cred'))).toBe('s3cret!');
    expect(() => rotated.open(blob, credentialAad('org', 'other'))).toThrow();
    const resealed = rotated.resealIfStale(blob, credentialAad('org', 'cred'));
    expect(resealed).toMatch(/^v1\.new\./);
    expect(rotated.resealIfStale(resealed!, credentialAad('org', 'cred'))).toBeNull();
  });

  it('outside production a development key is used', () => {
    const s = loadProfileSecrets({ NODE_ENV: 'test' });
    expect(s.activeKeyId).toBe('dev');
    expect(s.open(s.seal('x', 'a'), 'a')).toBe('x');
  });
});
