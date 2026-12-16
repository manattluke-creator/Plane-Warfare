/**
 * Restores a backup made by db:export into the database at DATABASE_URL.
 *   DATABASE_URL='postgres://…' npm run db:import -- backups/plane-warfare-….json
 * Only adds what is missing: an account or moved-save record that already exists is left untouched,
 * so running it against a live database can never overwrite newer progress.
 */
import { readFileSync } from 'node:fs';
import { migrate, openDb } from '../server/db.ts';

const url = process.env.DATABASE_URL, file = process.argv[2];
if (!url || !file) { console.error('Usage: DATABASE_URL=… npm run db:import -- <backup file>'); process.exit(1); }
const data = JSON.parse(readFileSync(file, 'utf8')) as { accounts: Record<string, unknown>[]; migrations: Record<string, unknown>[] };
const sql = await openDb(url);
await migrate(sql);
let accounts = 0, moved = 0;
for (const a of data.accounts) {
  const r = await sql.query(
    `INSERT INTO accounts (id, username, uname, pass, recovery, profile, rev, guest, created, updated)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10) ON CONFLICT DO NOTHING RETURNING id`,
    [a.id, a.username, a.uname, a.pass, a.recovery, JSON.stringify(a.profile), a.rev, a.guest, a.created, a.updated]);
  accounts += r.rows.length;
}
for (const m of data.migrations) {
  const r = await sql.query('INSERT INTO migrations (guest, account, save, at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING guest', [m.guest, m.account, m.save, m.at]);
  moved += r.rows.length;
}
await sql.close();
console.log(`Restored ${accounts} of ${data.accounts.length} accounts and ${moved} of ${data.migrations.length} moved guest saves (the rest were already there).`);
