/**
 * The permanent database: any PostgreSQL server reached through DATABASE_URL (the free Neon plan is
 * what the project documents). The address is a secret and is only ever read from the environment.
 * `pglite:` addresses run an embedded PostgreSQL for local development and the automated tests.
 */
import pg from 'pg';

export interface Sql {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  close(): Promise<void>;
}

export async function openDb(url: string): Promise<Sql> {
  if (url.startsWith('pglite:')) {
    // A development-only package: never installed on the game server, never reached with a real database address.
    const { PGlite } = await import('@electric-sql/pglite');
    const dir = url.slice('pglite:'.length).replace(/^\/\//, '');
    const db = new PGlite(dir && dir !== 'memory' ? dir : undefined);
    await db.waitReady;
    return { query: (text, params) => db.query(text, params) as Promise<{ rows: Record<string, unknown>[] }>, close: () => db.close() };
  }
  // Encryption is decided here, not by whatever the address says: always on and always verified,
  // except for a database on this same machine.
  const u = new URL(url);
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.searchParams.get('sslmode') === 'disable';
  u.searchParams.delete('sslmode');
  const pool = new pg.Pool({
    connectionString: u.toString(), max: Number(process.env.DB_POOL ?? 3),
    // Idle connections are let go quickly so a serverless database can go back to sleep.
    idleTimeoutMillis: 20_000, connectionTimeoutMillis: 15_000, statement_timeout: 15_000,
    ssl: local ? false : { rejectUnauthorized: true },
  });
  pool.on('error', () => { /* a dropped idle connection; the next query opens a new one */ });
  // A serverless database drops connections when it goes to sleep. A read that hits a dead connection is
  // simply asked again; writes are never repeated blindly (their callers retry or report the failure).
  const dropped = (e: unknown): boolean => /ECONNRESET|EPIPE|ETIMEDOUT|Connection terminated|connection timeout/i.test(`${(e as { code?: string }).code ?? ''} ${(e as Error).message ?? ''}`);
  return {
    query: async (text, params) => {
      try { return await pool.query(text, params as unknown[]); } catch (e) {
        if (!/^\s*SELECT/i.test(text) || !dropped(e)) throw e;
        return pool.query(text, params as unknown[]);
      }
    },
    close: () => pool.end(),
  };
}

/**
 * Schema changes, applied in order and recorded so each runs once. Every statement is written to be
 * safe to repeat and none ever drops or rewrites existing data.
 */
const STEPS: string[][] = [
  [
    `CREATE TABLE IF NOT EXISTS accounts (
      id text PRIMARY KEY,
      username text NOT NULL,
      uname text NOT NULL UNIQUE,
      pass text NOT NULL,
      recovery text NOT NULL,
      profile jsonb NOT NULL,
      rev bigint NOT NULL DEFAULT 0,
      guest text,
      created bigint NOT NULL,
      updated bigint NOT NULL
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      token text PRIMARY KEY,
      account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      created bigint NOT NULL,
      expires bigint NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS sessions_account ON sessions (account)',
    // One row per guest identity ever moved into an account, with the save exactly as it was presented.
    `CREATE TABLE IF NOT EXISTS migrations (
      guest text PRIMARY KEY,
      account text NOT NULL,
      save text NOT NULL,
      at bigint NOT NULL
    )`,
  ],
  // Squadrons, friends and blocking. Only new tables: nothing that already exists is touched.
  [
    `CREATE TABLE IF NOT EXISTS squadrons (
      id text PRIMARY KEY,
      name text NOT NULL,
      uname text NOT NULL UNIQUE,
      tag text NOT NULL UNIQUE,
      open boolean NOT NULL DEFAULT false,
      bank jsonb NOT NULL DEFAULT '{}'::jsonb,
      created bigint NOT NULL
    )`,
    // The account is the key, so one pilot can never be in two squadrons.
    `CREATE TABLE IF NOT EXISTS squad_members (
      account text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      squad text NOT NULL REFERENCES squadrons(id) ON DELETE CASCADE,
      role smallint NOT NULL DEFAULT 0,
      base jsonb NOT NULL DEFAULT '{}'::jsonb,
      joined bigint NOT NULL
    )`,
    'CREATE INDEX IF NOT EXISTS squad_members_squad ON squad_members (squad)',
    // invited = true: the squadron asked the pilot; false: the pilot asked the squadron.
    `CREATE TABLE IF NOT EXISTS squad_asks (
      squad text NOT NULL REFERENCES squadrons(id) ON DELETE CASCADE,
      account text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      invited boolean NOT NULL,
      at bigint NOT NULL,
      PRIMARY KEY (squad, account)
    )`,
    'CREATE INDEX IF NOT EXISTS squad_asks_account ON squad_asks (account)',
    // a asked b; ok once b has accepted.
    `CREATE TABLE IF NOT EXISTS friends (
      a text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      b text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      ok boolean NOT NULL DEFAULT false,
      at bigint NOT NULL,
      PRIMARY KEY (a, b)
    )`,
    'CREATE INDEX IF NOT EXISTS friends_b ON friends (b)',
    `CREATE TABLE IF NOT EXISTS blocks (
      a text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      b text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      at bigint NOT NULL,
      PRIMARY KEY (a, b)
    )`,
    'CREATE INDEX IF NOT EXISTS blocks_b ON blocks (b)',
    `CREATE TABLE IF NOT EXISTS social_prefs (
      account text PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      prefs jsonb NOT NULL
    )`,
  ],
  // The developer's activity log. Only new tables: nothing that already exists is touched.
  [
    `CREATE TABLE IF NOT EXISTS act_sessions (
      id text PRIMARY KEY,
      account text,
      name text NOT NULL,
      guest boolean NOT NULL,
      started bigint NOT NULL,
      ended bigint,
      how text,
      reconnects int NOT NULL DEFAULT 0,
      played text NOT NULL DEFAULT ''
    )`,
    'CREATE INDEX IF NOT EXISTS act_sessions_started ON act_sessions (started)',
    `CREATE TABLE IF NOT EXISTS act_events (
      id bigint PRIMARY KEY,
      session text NOT NULL,
      at bigint NOT NULL,
      kind text NOT NULL,
      mode text,
      map smallint,
      how text
    )`,
    'CREATE INDEX IF NOT EXISTS act_events_at ON act_events (at)',
    'CREATE INDEX IF NOT EXISTS act_events_session ON act_events (session)',
    'CREATE TABLE IF NOT EXISTS act_peaks (hour int PRIMARY KEY, peak int NOT NULL)',
    'CREATE TABLE IF NOT EXISTS server_settings (k text PRIMARY KEY, v text NOT NULL)',
    // Who may read that log is settled here, once, as an account id: the one account that held the name when this step
    // ran. Because the step never runs again, nobody who takes the name later (on any database) is ever let in by it.
    `INSERT INTO server_settings (k, v) VALUES ('dev_account', COALESCE((SELECT id FROM accounts WHERE uname = 'dev' AND created = 1797461959738), ''))
     ON CONFLICT (k) DO NOTHING`,
  ],
  // Wrong Developer Panel codes, per browser, network and server. Only a new table: nothing that exists is touched.
  [
    `CREATE TABLE IF NOT EXISTS dev_guard (
      k text PRIMARY KEY,
      fails int NOT NULL DEFAULT 0,
      since bigint NOT NULL,
      until bigint NOT NULL DEFAULT 0,
      trusted boolean NOT NULL DEFAULT false
    )`,
  ],
];

export async function migrate(sql: Sql): Promise<void> {
  await sql.query('CREATE TABLE IF NOT EXISTS schema_version (v int PRIMARY KEY, at bigint NOT NULL)');
  const have = new Set((await sql.query('SELECT v FROM schema_version')).rows.map((r) => Number(r.v)));
  for (let i = 0; i < STEPS.length; i++) {
    if (have.has(i + 1)) continue;
    for (const step of STEPS[i]) await sql.query(step);
    await sql.query('INSERT INTO schema_version (v, at) VALUES ($1, $2) ON CONFLICT (v) DO NOTHING', [i + 1, Date.now()]);
  }
}
