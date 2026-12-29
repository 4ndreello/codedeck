import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { getPaths, ensureDirs } from "../config/paths.js";

export interface DatabaseOptions {
  readOnly?: boolean;
}

export class Database {
  private db: DatabaseSync;
  private dbPath: string;
  private readOnly: boolean;

  constructor(dbPath?: string, options?: DatabaseOptions) {
    const p = getPaths();
    this.dbPath = dbPath ?? p.db;
    this.readOnly = options?.readOnly ?? false;
    if (!this.readOnly) {
      ensureDirs();
      // Ensure parent dir exists
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath, { readOnly: this.readOnly });
    if (!this.readOnly) {
      this.migrate();
    } else {
      try {
        this.db.exec(`PRAGMA busy_timeout = 5000;`);
      } catch {
        // Best-effort in read-only mode
      }
    }
  }

  private migrate(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;
      PRAGMA wal_autocheckpoint = 1000;

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        run_id TEXT,
        name TEXT,
        agent TEXT NOT NULL,
        native_session_id TEXT,
        model TEXT,
        status TEXT NOT NULL,
        repository TEXT,
        cwd TEXT NOT NULL,
        worktree TEXT,
        branch TEXT,
        base_commit TEXT,
        pid INTEGER,
        pid_start_time TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        usage_input_tokens INTEGER,
        usage_output_tokens INTEGER,
        usage_cached_tokens INTEGER,
        usage_cost REAL,
        last_event TEXT,
        pending_message TEXT,
        pending_at TEXT,
        dismissed_at TEXT,
        effort TEXT,
        fast INTEGER NOT NULL DEFAULT 0,
        sandbox TEXT,
        dangerously_bypass_approvals_and_sandbox INTEGER,
        origin TEXT,
        parent_id TEXT,
        role TEXT
      );

      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        type TEXT NOT NULL,
        timestamp TEXT NOT NULL,
        normalized_payload TEXT NOT NULL,
        raw_payload TEXT,
        source_key TEXT,
        FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS claims (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        path_glob TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS usage_sources (
        source_key TEXT PRIMARY KEY,
        cost REAL,
        input_tokens INTEGER,
        output_tokens INTEGER,
        cached_tokens INTEGER,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS usage_attributions (
        session_id TEXT NOT NULL,
        source_key TEXT NOT NULL,
        cost REAL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cached_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (session_id, source_key),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (source_key) REFERENCES usage_sources(source_key) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS session_native_links (
        session_id TEXT NOT NULL,
        native_id TEXT NOT NULL,
        linked_at TEXT NOT NULL,
        reconciled_at TEXT,
        state TEXT,
        PRIMARY KEY (session_id, native_id),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS usage_legacy (
        native_id TEXT PRIMARY KEY,
        ended_at TEXT NOT NULL,
        cwd TEXT,
        repository TEXT,
        model TEXT,
        cost REAL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cached_tokens INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS cards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project TEXT NOT NULL,
        title TEXT NOT NULL,
        stage TEXT NOT NULL,
        ref TEXT,
        revision INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cards_project ON cards(project, archived, id);

      CREATE TABLE IF NOT EXISTS card_revisions (
        card_id INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        body TEXT NOT NULL,
        author TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (card_id, revision)
      );

      CREATE TABLE IF NOT EXISTS card_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        card_id INTEGER NOT NULL,
        type TEXT NOT NULL,
        author TEXT NOT NULL,
        created_at TEXT NOT NULL,
        data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_card_events_card ON card_events(card_id, id);

      -- One row per \`codedeck night\`; ended_at is NULL while it goes on.
      CREATE TABLE IF NOT EXISTS nights (
        session_id TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        card_id INTEGER NOT NULL,
        goal TEXT,
        until TEXT NOT NULL,
        started_at TEXT NOT NULL,
        turn_at TEXT NOT NULL,
        turns INTEGER NOT NULL DEFAULT 0,
        idle_turns INTEGER NOT NULL DEFAULT 0,
        closing_at TEXT,
        ended_at TEXT,
        outcome TEXT
      );
      CREATE TABLE IF NOT EXISTS harness_cooldowns (
        harness TEXT PRIMARY KEY,
        until TEXT NOT NULL,
        reason TEXT,
        updated_at TEXT NOT NULL
      );
      -- Successor of harness_cooldowns, which keyed on the harness alone.
      -- provider is '' when the limit covers the whole harness.
      CREATE TABLE IF NOT EXISTS provider_cooldowns (
        harness TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT '',
        until TEXT NOT NULL,
        reason TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (harness, provider)
      );

      CREATE INDEX IF NOT EXISTS idx_events_session_seq ON events(session_id, sequence);
      -- Per-type lookups (session.started counts on every usage.updated,
      -- session.fallback scans on every session.list) would otherwise walk
      -- every event of the session through idx_events_session_seq.
      CREATE INDEX IF NOT EXISTS idx_events_session_type_seq ON events(session_id, type, sequence);
      CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);
      CREATE INDEX IF NOT EXISTS idx_sessions_created ON sessions(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_usage_attributions_source_key ON usage_attributions(source_key);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_claims_active_session_path
        ON claims(session_id, path_glob) WHERE active = 1;
    `);

    this.addMissingColumns();
    this.moveHarnessCooldowns();
  }

  // Moved, not copied: a row left behind would bring a cleared cooldown back
  // on the next open. The old table stays, because a daemon from before the
  // upgrade may still be writing to it.
  private moveHarnessCooldowns(): void {
    if (this.db.prepare(`SELECT 1 FROM harness_cooldowns LIMIT 1`).get() === undefined) return;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec(`
        INSERT INTO provider_cooldowns (harness, provider, until, reason, updated_at)
          SELECT harness, '', until, reason, updated_at FROM harness_cooldowns WHERE true
          ON CONFLICT(harness, provider) DO UPDATE SET
            until = excluded.until, reason = excluded.reason, updated_at = excluded.updated_at
          WHERE excluded.until > provider_cooldowns.until;
        DELETE FROM harness_cooldowns;
      `);
      this.db.exec("COMMIT");
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  // CREATE TABLE IF NOT EXISTS is a no-op on databases that already exist, so
  // columns added after the first release have to be applied explicitly or
  // every existing ~/.codedeck/codedeck.db throws "no such column".
  private addMissingColumns(): void {
    const existing = new Set(
      (this.db.prepare(`PRAGMA table_info(sessions)`).all() as any[]).map((c) => c.name as string),
    );
    const additions: Array<[string, string]> = [
      ["effort", "TEXT"],
      ["fast", "INTEGER NOT NULL DEFAULT 0"],
      ["sandbox", "TEXT"],
      ["dangerously_bypass_approvals_and_sandbox", "INTEGER"],
      ["failure", "TEXT"],
      ["log_offset", "INTEGER"],
      ["stderr_offset", "INTEGER"],
      ["pid_start_time", "TEXT"],
      ["run_id", "TEXT"],
      ["origin", "TEXT"],
      ["pending_message", "TEXT"],
      ["pending_at", "TEXT"],
      ["dismissed_at", "TEXT"],
      ["parent_id", "TEXT"],
      ["role", "TEXT"],
      ["card_id", "INTEGER"],
      ["retry_at", "TEXT"],
    ];
    for (const [name, type] of additions) {
      if (!existing.has(name)) this.db.exec(`ALTER TABLE sessions ADD COLUMN ${name} ${type}`);
    }
    const eventColumns = new Set(
      (this.db.prepare(`PRAGMA table_info(events)`).all() as any[]).map((c) => c.name as string),
    );
    if (!eventColumns.has("source_key")) this.db.exec(`ALTER TABLE events ADD COLUMN source_key TEXT`);
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_events_source_key ON events(session_id, source_key) WHERE source_key IS NOT NULL`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_sessions_run_id ON sessions(run_id)`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_sessions_usage_created ON sessions(created_at DESC, repository, agent, model)`);
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_sessions_card ON sessions(card_id) WHERE card_id IS NOT NULL`);
    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS cards_no_delete
        BEFORE DELETE ON cards
        BEGIN
          SELECT RAISE(ABORT, 'board history is append-only');
        END;
      CREATE TRIGGER IF NOT EXISTS card_revisions_no_update
        BEFORE UPDATE ON card_revisions
        BEGIN
          SELECT RAISE(ABORT, 'board history is append-only');
        END;
      CREATE TRIGGER IF NOT EXISTS card_revisions_no_delete
        BEFORE DELETE ON card_revisions
        BEGIN
          SELECT RAISE(ABORT, 'board history is append-only');
        END;
      CREATE TRIGGER IF NOT EXISTS card_events_no_update
        BEFORE UPDATE ON card_events
        BEGIN
          SELECT RAISE(ABORT, 'board history is append-only');
        END;
      CREATE TRIGGER IF NOT EXISTS card_events_no_delete
        BEFORE DELETE ON card_events
        BEGIN
          SELECT RAISE(ABORT, 'board history is append-only');
        END;
    `);
  }

  getHandle(): DatabaseSync {
    return this.db;
  }

  close(): void {
    if (!this.readOnly) {
      try {
        this.db.exec(`PRAGMA wal_checkpoint(TRUNCATE);`);
      } catch {
        // Best-effort: checkpoint must never block closing.
      }
    }
    this.db.close();
  }

  getPath(): string {
    return this.dbPath;
  }
}

let singleton: Database | null = null;

export function getDatabase(dbPath?: string, options?: DatabaseOptions): Database {
  if (options?.readOnly) return new Database(dbPath, options);
  if (dbPath) return new Database(dbPath, options);
  if (!singleton) singleton = new Database(undefined, options);
  return singleton;
}

