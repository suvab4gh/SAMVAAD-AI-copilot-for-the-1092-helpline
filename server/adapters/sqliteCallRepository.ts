// CallRepository on SQLite, using Node's built-in driver (node:sqlite): no native build, no extra dependency.
// Good for one server; swap for Postgres when you run more than one (ADR-0001).

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { CallEventRecord, CallRepository } from '../application/ports';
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
  // v3: append-only audit trail (accountability / RTI); deleted with its call by the retention purge
  `CREATE TABLE call_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     call_id TEXT NOT NULL REFERENCES calls(id) ON DELETE CASCADE,
     at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
     from_state TEXT,
     to_state TEXT NOT NULL,
     action TEXT NOT NULL,
     reason TEXT
   );
   CREATE INDEX idx_call_events_call ON call_events(call_id, id);`,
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
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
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

  async save(c: Call, e: Omit<CallEventRecord, 'at'>): Promise<void> {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `INSERT INTO calls (id, state, transcript, llm_json, failures, updated_at)
           VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(id) DO UPDATE SET state = excluded.state, transcript = excluded.transcript,
             llm_json = excluded.llm_json, failures = excluded.failures, updated_at = CURRENT_TIMESTAMP`,
        )
        .run(c.id, c.state, c.transcript, c.analysis ? JSON.stringify(c.analysis) : null, c.failures);
      this.db
        .prepare('INSERT INTO call_events (call_id, from_state, to_state, action, reason) VALUES (?, ?, ?, ?, ?)')
        .run(c.id, e.from, e.to, e.action, e.reason ?? null);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  async events(id: string): Promise<CallEventRecord[]> {
    const rows = this.db
      .prepare('SELECT at, from_state, to_state, action, reason FROM call_events WHERE call_id = ? ORDER BY id')
      .all(id) as { at: string; from_state: string | null; to_state: string; action: string; reason: string | null }[];
    return rows.map((r) => ({
      at: r.at,
      from: r.from_state as CallEventRecord['from'],
      to: r.to_state as CallEventRecord['to'],
      action: r.action as CallEventRecord['action'],
      ...(r.reason ? { reason: r.reason as CallEventRecord['reason'] } : {}),
    }));
  }

  async purgeOlderThan(days: number): Promise<number> {
    const r = this.db.prepare(`DELETE FROM calls WHERE created_at < datetime('now', ?)`).run(`-${days} days`);
    return Number(r.changes);
  }

  async ping(): Promise<void> {
    this.db.prepare('SELECT 1').get();
  }

  /** Consistent online copy, safe while the server runs (WAL). Used by `npm run backup`. */
  backupTo(file: string): void {
    this.db.prepare('VACUUM INTO ?').run(file);
  }

  async close(): Promise<void> {
    this.db.close();
  }
}
