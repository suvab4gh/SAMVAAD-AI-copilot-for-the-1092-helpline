// CallRepository on SQLite, using Node's built-in driver (node:sqlite): no native build, no extra dependency.
// Good for one server; swap for Postgres when you run more than one (ADR-0001).

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CallRepository } from '../application/ports';
import type { Call } from '../domain/callStateMachine';
import { parseAnalysis } from '../domain/analysis';

// Index = schema version. Never edit an old entry; append a new one.
const MIGRATIONS = [
  // v1: the original table (kept so existing calls.db files upgrade in place)
  `CREATE TABLE IF NOT EXISTS calls (
     id TEXT PRIMARY KEY,
     state TEXT CHECK(state IN ('UNVERIFIED','VERIFYING','CONFIRMED','ESCALATED')),
     transcript TEXT,
     llm_json TEXT,
     created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
   );`,
  // v2: verification attempts, last-change time, index for retention purge
  `ALTER TABLE calls ADD COLUMN failures INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE calls ADD COLUMN updated_at TIMESTAMP;
   CREATE INDEX IF NOT EXISTS idx_calls_created_at ON calls(created_at);`,
];

interface Row {
  id: string;
  state: Call['state'] | null;
  transcript: string | null;
  llm_json: string | null;
  failures: number | null;
}

export class SqliteCallRepository implements CallRepository {
  private constructor(private readonly db: DatabaseSync) {}

  static async open(file: string): Promise<SqliteCallRepository> {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(file);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    const { user_version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
    for (let v = user_version; v < MIGRATIONS.length; v++) {
      db.exec('BEGIN');
      try {
        // A v0 file created by the old server already has the v1 table: CREATE IF NOT EXISTS makes that a no-op.
        db.exec(MIGRATIONS[v]);
        db.exec(`PRAGMA user_version = ${v + 1}`);
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    }
    return new SqliteCallRepository(db);
  }

  async load(id: string): Promise<Call | null> {
    const r = this.db.prepare('SELECT id, state, transcript, llm_json, failures FROM calls WHERE id = ?').get(id) as Row | undefined;
    if (!r) return null;
    return {
      id: r.id,
      state: r.state ?? 'UNVERIFIED',
      failures: r.failures ?? 0,
      transcript: r.transcript ?? '',
      analysis: r.llm_json ? parseAnalysis(r.llm_json) : null,
    };
  }

  async save(c: Call): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO calls (id, state, transcript, llm_json, failures, updated_at)
         VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(id) DO UPDATE SET state = excluded.state, transcript = excluded.transcript,
           llm_json = excluded.llm_json, failures = excluded.failures, updated_at = CURRENT_TIMESTAMP`,
      )
      .run(c.id, c.state, c.transcript, c.analysis ? JSON.stringify(c.analysis) : null, c.failures);
  }

  async purgeOlderThan(days: number): Promise<number> {
    const r = this.db.prepare(`DELETE FROM calls WHERE created_at < datetime('now', ?)`).run(`-${days} days`);
    return Number(r.changes);
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
