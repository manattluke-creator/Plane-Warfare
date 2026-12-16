/**
 * Writes a backup of every account (and the record of moved guest saves) to backups/ on this computer.
 *   DATABASE_URL='postgres://…' npm run db:export
 * The file holds usernames, password hashes and progress: keep it private. backups/ is ignored by Git.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { openDb } from '../server/db.ts';

const url = process.env.DATABASE_URL;
if (!url) { console.error('Set DATABASE_URL to the database address first (it is shown in the Neon dashboard).'); process.exit(1); }
const sql = await openDb(url);
const out: Record<string, unknown> = { exported: new Date().toISOString() };
// Sessions are left out on purpose: they only say who is signed in, and everyone can simply log in again.
for (const table of ['schema_version', 'accounts', 'migrations']) out[table] = (await sql.query(`SELECT * FROM ${table}`)).rows;
await sql.close();
mkdirSync('backups', { recursive: true });
const file = `backups/plane-warfare-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(file, JSON.stringify(out), { mode: 0o600 });
console.log(`Saved ${(out.accounts as unknown[]).length} accounts and ${(out.migrations as unknown[]).length} moved guest saves to ${file}`);
