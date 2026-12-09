import { describe, expect, it } from 'vitest';
import { DatabaseConfigError, resolvePoolSettings } from '../src/config';

const NEON =
  'postgresql://app:secret@ep-example-123456-pooler.us-east-2.aws.neon.tech/deypth?sslmode=require&channel_binding=require';

describe('Database pool settings and TLS policy', () => {
  it('returns null without DATABASE_URL (transient mode)', () => {
    expect(resolvePoolSettings({})).toBeNull();
  });

  it('verifies certificates whenever TLS is enabled', () => {
    const settings = resolvePoolSettings({ DATABASE_URL: NEON, NODE_ENV: 'production' });
    expect(settings?.ssl).toEqual({ rejectUnauthorized: true });
    // TLS parameters are stripped so the URL cannot override the policy.
    expect(settings?.connectionString).not.toContain('sslmode');
    expect(settings?.connectionString).toContain('channel_binding=require');
  });

  it('passes a configured CA bundle through', () => {
    const settings = resolvePoolSettings({
      DATABASE_URL: 'postgresql://u:p@db.example.test/x',
      DB_SSL: 'true',
      DB_SSL_CA: '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----',
    });
    expect(settings?.ssl).toMatchObject({ rejectUnauthorized: true });
    expect((settings?.ssl as { ca?: string }).ca).toContain('BEGIN CERTIFICATE');
  });

  it('refuses sslmode=no-verify', () => {
    expect(() =>
      resolvePoolSettings({ DATABASE_URL: 'postgresql://u:p@h/x?sslmode=no-verify' }),
    ).toThrow(DatabaseConfigError);
  });

  it('requires TLS in production and allows plain local connections in development', () => {
    expect(() =>
      resolvePoolSettings({ DATABASE_URL: 'postgresql://u:p@h/x', NODE_ENV: 'production' }),
    ).toThrow(/TLS/);
    expect(
      resolvePoolSettings({ DATABASE_URL: 'postgresql://u:p@localhost/x', NODE_ENV: 'development' })
        ?.ssl,
    ).toBe(false);
  });

  it('accepts postgres:// URLs and clamps the pool size', () => {
    const settings = resolvePoolSettings({
      DATABASE_URL: 'postgres://u:p@localhost/x',
      DB_MAX_CONNECTIONS: '500',
    });
    expect(settings?.max).toBe(20);
    expect(resolvePoolSettings({ DATABASE_URL: 'postgres://u:p@localhost/x' })?.max).toBe(10);
  });

  it('rejects non-PostgreSQL URLs without echoing them', () => {
    try {
      resolvePoolSettings({ DATABASE_URL: 'mysql://user:topsecret@h/x' });
      throw new Error('expected rejection');
    } catch (err) {
      expect(err).toBeInstanceOf(DatabaseConfigError);
      expect((err as Error).message).not.toContain('topsecret');
    }
  });
});
