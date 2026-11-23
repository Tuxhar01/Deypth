import { describe, expect, it } from 'vitest';
import { parseDatabaseConfig } from '../src/index';

describe('Database Configuration', () => {
  it('returns null when DATABASE_URL is not provided', () => {
    expect(parseDatabaseConfig({})).toBeNull();
  });

  it('parses valid PostgreSQL URL and default settings', () => {
    const config = parseDatabaseConfig({
      DATABASE_URL: 'postgresql://user:pass@localhost:5432/ghostwriter',
    });

    expect(config).not.toBeNull();
    expect(config?.url).toBe('postgresql://user:pass@localhost:5432/ghostwriter');
    expect(config?.maxConnections).toBe(10);
    expect(config?.ssl).toBe(false);
  });

  it('rejects non-postgres database URLs', () => {
    expect(() =>
      parseDatabaseConfig({
        DATABASE_URL: 'mysql://user:pass@localhost:3306/ghostwriter',
      }),
    ).toThrow();
  });
});
