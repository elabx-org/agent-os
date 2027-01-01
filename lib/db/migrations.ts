import type Database from "better-sqlite3";

interface Migration {
  id: number;
  name: string;
  up: (db: Database.Database) => void;
}

/**
 * ALTER TABLE ADD COLUMN unless the column is there. The runner records a
 * migration that throws "duplicate column" as applied, which would skip the
 * statements after it; new migrations use this instead.
 */
export function addColumnIfMissing(
  db: Database.Database,
  table: string,
  column: string,
  type: string
): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as {
    name: string;
  }[];
  if (columns.some((c) => c.name === column)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

/** A migration of several statements that applies fully or not at all */
function atomic(up: Migration["up"]): Migration["up"] {
  return (db) => db.transaction(() => up(db))();
}

// All migrations in order - never modify existing ones, only add new
const migrations: Migration[] = [
  {
    id: 1,
    name: "add_group_path_to_sessions",
    up: (db) => {
      db.exec(
        `ALTER TABLE sessions ADD COLUMN group_path TEXT NOT NULL DEFAULT 'sessions'`
      );
    },
  },
  {
    id: 2,
    name: "add_agent_type_to_sessions",
    up: (db) => {
      db.exec(
        `ALTER TABLE sessions ADD COLUMN agent_type TEXT NOT NULL DEFAULT 'claude'`
      );
    },
  },
  {
    id: 3,
    name: "add_worktree_columns_to_sessions",
    up: (db) => {
      db.exec(`ALTER TABLE sessions ADD COLUMN worktree_path TEXT`);
      db.exec(`ALTER TABLE sessions ADD COLUMN branch_name TEXT`);
      db.exec(`ALTER TABLE sessions ADD COLUMN base_branch TEXT`);
      db.exec(`ALTER TABLE sessions ADD COLUMN dev_server_port INTEGER`);
    },
  },
  {
    id: 4,
    name: "add_pr_tracking_to_sessions",
    up: (db) => {
      db.exec(`ALTER TABLE sessions ADD COLUMN pr_url TEXT`);
      db.exec(`ALTER TABLE sessions ADD COLUMN pr_number INTEGER`);
      db.exec(`ALTER TABLE sessions ADD COLUMN pr_status TEXT`);
    },
  },
  {
    id: 5,
    name: "add_group_path_index",
    up: (db) => {
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_sessions_group ON sessions(group_path)`
      );
    },
  },
  {
    id: 6,
    name: "add_orchestration_columns_to_sessions",
    up: (db) => {
      db.exec(
        `ALTER TABLE sessions ADD COLUMN conductor_session_id TEXT REFERENCES sessions(id)`
      );
      db.exec(`ALTER TABLE sessions ADD COLUMN worker_task TEXT`);
      db.exec(`ALTER TABLE sessions ADD COLUMN worker_status TEXT`);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_sessions_conductor ON sessions(conductor_session_id)`
      );
    },
  },
  {
    id: 7,
    name: "add_auto_approve_to_sessions",
    up: (db) => {
      db.exec(
        `ALTER TABLE sessions ADD COLUMN auto_approve INTEGER NOT NULL DEFAULT 0`
      );
    },
  },
  {
    id: 8,
    name: "add_dev_server_columns",
    up: (db) => {
      db.exec(
        `ALTER TABLE dev_servers ADD COLUMN type TEXT NOT NULL DEFAULT 'node'`
      );
      db.exec(
        `ALTER TABLE dev_servers ADD COLUMN name TEXT NOT NULL DEFAULT ''`
      );
      db.exec(
        `ALTER TABLE dev_servers ADD COLUMN command TEXT NOT NULL DEFAULT ''`
      );
      db.exec(`ALTER TABLE dev_servers ADD COLUMN pid INTEGER`);
      db.exec(
        `ALTER TABLE dev_servers ADD COLUMN working_directory TEXT NOT NULL DEFAULT ''`
      );
    },
  },
  {
    id: 9,
    name: "add_project_id_to_sessions",
    up: (db) => {
      db.exec(
        `ALTER TABLE sessions ADD COLUMN project_id TEXT REFERENCES projects(id)`
      );
      db.exec(
        `UPDATE sessions SET project_id = 'uncategorized' WHERE project_id IS NULL`
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id)`
      );
    },
  },
  {
    id: 10,
    name: "add_project_id_to_dev_servers",
    up: (db) => {
      // Check if column exists first
      const cols = db.prepare(`PRAGMA table_info(dev_servers)`).all() as {
        name: string;
      }[];
      if (cols.some((c) => c.name === "project_id")) return;

      db.exec(
        `ALTER TABLE dev_servers ADD COLUMN project_id TEXT REFERENCES projects(id)`
      );
      // Migrate from session_id if it exists
      const hasSessionId = cols.some((c) => c.name === "session_id");
      if (hasSessionId) {
        db.exec(`
          UPDATE dev_servers
          SET project_id = (
            SELECT COALESCE(s.project_id, 'uncategorized')
            FROM sessions s
            WHERE s.id = dev_servers.session_id
          )
          WHERE project_id IS NULL
        `);
      }
      db.exec(
        `UPDATE dev_servers SET project_id = 'uncategorized' WHERE project_id IS NULL`
      );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_dev_servers_project ON dev_servers(project_id)`
      );
    },
  },
  {
    id: 11,
    name: "add_tmux_name_to_sessions",
    up: (db) => {
      db.exec(`ALTER TABLE sessions ADD COLUMN tmux_name TEXT`);
      // Backfill existing sessions with computed tmux name
      db.exec(
        `UPDATE sessions SET tmux_name = agent_type || '-' || id WHERE tmux_name IS NULL`
      );
    },
  },
  {
    id: 12,
    name: "add_initial_prompt_to_projects",
    up: (db) => {
      db.exec(`ALTER TABLE projects ADD COLUMN initial_prompt TEXT`);
    },
  },
  {
    id: 13,
    name: "add_project_repositories_table",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS project_repositories (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          name TEXT NOT NULL,
          path TEXT NOT NULL,
          is_primary INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        )
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_project_repositories_project ON project_repositories(project_id)`
      );
    },
  },
  {
    id: 14,
    name: "add_continue_session_to_sessions",
    up: (db) => {
      db.exec(
        `ALTER TABLE sessions ADD COLUMN continue_session INTEGER NOT NULL DEFAULT 0`
      );
    },
  },
  {
    id: 15,
    name: "add_store_tables",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS store_sources (
          id TEXT PRIMARY KEY,
          repo TEXT NOT NULL,
          branch TEXT NOT NULL DEFAULT 'main',
          type TEXT NOT NULL DEFAULT 'skill',
          label TEXT NOT NULL,
          is_builtin INTEGER NOT NULL DEFAULT 0,
          last_synced_at TEXT,
          sync_status TEXT NOT NULL DEFAULT 'pending',
          sync_error TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);

      db.exec(`
        CREATE TABLE IF NOT EXISTS store_items (
          id TEXT PRIMARY KEY,
          source_id TEXT,
          type TEXT NOT NULL,
          dir_name TEXT NOT NULL,
          name TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '',
          source_label TEXT NOT NULL DEFAULT '',
          url TEXT NOT NULL DEFAULT '',
          content_url TEXT NOT NULL DEFAULT '',
          contents_url TEXT NOT NULL DEFAULT '',
          raw_base TEXT NOT NULL DEFAULT '',
          is_enriched INTEGER NOT NULL DEFAULT 0,
          mcp_version TEXT,
          mcp_registry_type TEXT,
          mcp_package_identifier TEXT,
          mcp_repo_url TEXT,
          mcp_env_vars TEXT,
          download_files TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (source_id) REFERENCES store_sources(id) ON DELETE CASCADE
        )
      `);

      db.exec(`CREATE INDEX IF NOT EXISTS idx_store_items_source ON store_items(source_id)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_store_items_type ON store_items(type)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_store_items_enriched ON store_items(is_enriched)`);

      // Seed built-in sources
      const insert = db.prepare(
        `INSERT OR IGNORE INTO store_sources (id, repo, branch, type, label, is_builtin) VALUES (?, ?, ?, ?, ?, 1)`
      );
      insert.run("builtin-anthropic", "anthropics/skills", "main", "skill", "Anthropic");
      insert.run("builtin-daymade", "daymade/claude-code-skills", "main", "skill", "daymade");
      insert.run("builtin-voltagent", "VoltAgent/awesome-claude-code-subagents", "main", "agent", "VoltAgent");
    },
  },
  {
    id: 16,
    name: "add_git_sync_interval_to_projects",
    up: (db) => {
      db.exec(
        `ALTER TABLE projects ADD COLUMN git_sync_interval INTEGER NOT NULL DEFAULT 0`
      );
    },
  },
  {
    id: 17,
    name: "add_preferences_table",
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS preferences (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);
    },
  },
  {
    id: 18,
    name: "add_pinned_order_to_sessions",
    up: (db) => {
      // Null: not pinned. Pinned sessions lead their project in this order
      db.exec(`ALTER TABLE sessions ADD COLUMN pinned_order INTEGER`);
    },
  },
  {
    id: 19,
    name: "add_instructions_to_projects",
    up: (db) => {
      // Standing rules every Claude session in the project starts with
      db.exec(`ALTER TABLE projects ADD COLUMN instructions TEXT`);
    },
  },
  {
    id: 20,
    name: "add_hooks_to_projects",
    up: (db) => {
      // JSON list of Claude Code hooks every session in the project gets
      db.exec(`ALTER TABLE projects ADD COLUMN hooks TEXT`);
    },
  },
  {
    id: 21,
    name: "add_session_drafts_table",
    up: (db) => {
      // What's typed in a session's message box and not sent yet, so it
      // survives a reload and follows the user to another device
      db.exec(`
        CREATE TABLE IF NOT EXISTS session_drafts (
          session_id TEXT PRIMARY KEY,
          text TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )
      `);
    },
  },
  {
    id: 22,
    name: "add_permission_mode_to_sessions",
    up: atomic((db) => {
      addColumnIfMissing(db, "sessions", "permission_mode", "TEXT");
      addColumnIfMissing(db, "sessions", "permission_pending", "TEXT");
      addColumnIfMissing(db, "sessions", "launch_caps", "TEXT");
      // Codex's auto-approve flag is --full-auto (sandboxed), i.e. "auto";
      // every other agent's is its full access flag
      db.exec(
        `UPDATE sessions SET permission_mode = CASE WHEN agent_type = 'codex' THEN 'auto' ELSE 'bypassPermissions' END WHERE auto_approve = 1 AND permission_mode IS NULL`
      );
    }),
  },
  {
    id: 23,
    name: "add_agent_actions_table",
    up: atomic((db) => {
      // What agents tried on other sessions' permissions, allowed or refused
      db.exec(`
        CREATE TABLE IF NOT EXISTS agent_actions (
          id INTEGER PRIMARY KEY,
          actor_session_id TEXT,
          actor_tmux TEXT,
          target_session_id TEXT NOT NULL,
          action TEXT NOT NULL,
          allowed INTEGER NOT NULL,
          detail TEXT,
          at INTEGER NOT NULL
        )
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_agent_actions_target ON agent_actions(target_session_id, at)`
      );
    }),
  },
  {
    id: 24,
    name: "add_pinned_and_group_to_projects",
    up: atomic((db) => {
      // Projects page: pinned ones on top, then the user's own groups
      addColumnIfMissing(db, "projects", "pinned", "INTEGER NOT NULL DEFAULT 0");
      addColumnIfMissing(db, "projects", "group_name", "TEXT");
    }),
  },
  {
    id: 25,
    name: "add_session_queue_table",
    up: atomic((db) => {
      // Messages waiting for a session to be ready (lib/queue/store.ts).
      // origin: user|system|agent; kind: message|command|resume|undo_notice
      // (an undo_notice is never sent alone: it prefixes the next message);
      // status: pending|sending|sent|cancelled|failed
      db.exec(`
        CREATE TABLE IF NOT EXISTS session_queue (
          id INTEGER PRIMARY KEY,
          session_id TEXT NOT NULL,
          position INTEGER NOT NULL,
          text TEXT NOT NULL,
          attachments TEXT,
          origin TEXT NOT NULL DEFAULT 'user',
          kind TEXT NOT NULL DEFAULT 'message',
          status TEXT NOT NULL DEFAULT 'pending',
          not_before INTEGER,
          created_at INTEGER NOT NULL,
          sent_at INTEGER,
          error TEXT
        )
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_queue_session ON session_queue(session_id, status, position)`
      );
    }),
  },
  {
    id: 26,
    name: "add_session_turns_table",
    up: atomic((db) => {
      // One row per agent turn with its snapshot refs (lib/turns.ts)
      db.exec(`
        CREATE TABLE IF NOT EXISTS session_turns (
          id INTEGER PRIMARY KEY,
          session_id TEXT NOT NULL,
          turn_no INTEGER NOT NULL,
          cwd TEXT NOT NULL,
          prompt_excerpt TEXT,
          transcript_uuid TEXT,
          pre_ref TEXT,
          post_ref TEXT,
          started_at INTEGER,
          ended_at INTEGER,
          files_json TEXT,
          touched_json TEXT,
          added INTEGER,
          removed INTEGER,
          undone_at INTEGER,
          UNIQUE(session_id, turn_no)
        )
      `);
    }),
  },
  {
    id: 27,
    name: "add_script_runs_and_project_trust_tables",
    up: atomic((db) => {
      // A project script's runs (lib/script-runs.ts); status:
      // running|passed|failed|stopped; times in epoch ms
      db.exec(`
        CREATE TABLE IF NOT EXISTS script_runs (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          script_id TEXT NOT NULL,
          command TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'running',
          exit_code INTEGER,
          pid INTEGER,
          log_path TEXT,
          started_at INTEGER NOT NULL,
          finished_at INTEGER
        )
      `);
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_script_runs_project ON script_runs(project_id, script_id, started_at)`
      );
      // Config file hashes the user approved (lib/project-config.ts)
      db.exec(`
        CREATE TABLE IF NOT EXISTS project_trust (
          project_id TEXT NOT NULL,
          config_hash TEXT NOT NULL,
          trusted_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, config_hash)
        )
      `);
    }),
  },
  {
    id: 28,
    name: "add_handoff_to_sessions",
    up: atomic((db) => {
      // M4: a session handed off to another agent stays listed, paused
      // (tmux ended, transcript kept); effort is applied on the next launch
      addColumnIfMissing(db, "sessions", "paused_at", "INTEGER");
      addColumnIfMissing(db, "sessions", "handoff_from_session_id", "TEXT");
      addColumnIfMissing(db, "sessions", "handoff_to_session_id", "TEXT");
      addColumnIfMissing(db, "sessions", "effort", "TEXT");
      // 1: the model was picked, so --model goes even for "sonnet" (which
      // otherwise stands for Claude's own default)
      addColumnIfMissing(db, "sessions", "model_pinned", "INTEGER");
    }),
  },
  {
    id: 29,
    name: "add_usage_limit_to_sessions",
    up: atomic((db) => {
      // Usage-limit "Limited" state and its resume (lib/limits)
      addColumnIfMissing(db, "sessions", "limited_at", "INTEGER");
      addColumnIfMissing(db, "sessions", "limited_until", "INTEGER");
      addColumnIfMissing(db, "sessions", "limit_kind", "TEXT");
      addColumnIfMissing(db, "sessions", "resume_policy", "TEXT");
      addColumnIfMissing(db, "sessions", "resume_text", "TEXT");
    }),
  },
  {
    id: 30,
    name: "add_settle_to_sessions",
    up: atomic((db) => {
      // M8: a settled session's tmux ended, its row and transcript stay
      // (lib/settle.ts); the PR poller keeps the branch's PR on the row
      addColumnIfMissing(db, "sessions", "settled_at", "INTEGER");
      addColumnIfMissing(db, "sessions", "settled_reason", "TEXT");
      addColumnIfMissing(db, "sessions", "pr_checks", "TEXT");
      addColumnIfMissing(db, "sessions", "pr_title", "TEXT");
      addColumnIfMissing(db, "sessions", "pr_merged_at", "INTEGER");
    }),
  },
  {
    id: 31,
    name: "add_session_summaries",
    up: atomic((db) => {
      // Attach a session with @ (M9): its summary, cached until the
      // transcript grows (lib/session-summaries.ts)
      db.exec(`
        CREATE TABLE IF NOT EXISTS session_summaries (
          session_id TEXT PRIMARY KEY,
          basis TEXT NOT NULL,
          text TEXT NOT NULL,
          tokens INTEGER NOT NULL,
          source TEXT NOT NULL,
          empty INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        )
      `);
      // The sessions a queued message attaches, resolved when it goes;
      // apart from attachments so an older build still reads those
      addColumnIfMissing(db, "session_queue", "sessions", "TEXT");
    }),
  },
  {
    id: 33,
    name: "add_review_comments_table",
    up: atomic((db) => {
      // Line comments on a session's diff (lib/review-comments.ts): the
      // desktop tray's until sent, the Duo's once sent; side old|new picks
      // which numbers start_line/end_line are; times in epoch ms
      db.exec(`
        CREATE TABLE IF NOT EXISTS review_comments (
          id INTEGER PRIMARY KEY,
          session_id TEXT NOT NULL,
          scope TEXT NOT NULL,
          path TEXT NOT NULL,
          side TEXT NOT NULL DEFAULT 'new',
          start_line INTEGER NOT NULL,
          end_line INTEGER NOT NULL,
          quote TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          sent_at INTEGER,
          queue_item_id INTEGER
        )
      `);
      // queue_item_id: the queued message (session_queue) carrying it,
      // until that one goes (sent_at) or is cancelled (back to pending)
      addColumnIfMissing(db, "review_comments", "queue_item_id", "INTEGER");
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_review_comments_session ON review_comments(session_id, sent_at, created_at)`
      );
    }),
  },
  {
    id: 34,
    name: "add_mocks_table",
    up: atomic((db) => {
      // Mocks sessions publish (lib/mocks.ts), from the Claude hook's
      // claude-state/mocks.jsonl; status ongoing|completed|rejected|abandoned,
      // status_by auto|user|session; times in epoch ms
      db.exec(`
        CREATE TABLE IF NOT EXISTS mocks (
          url TEXT PRIMARY KEY,
          session_id TEXT,
          project_id TEXT,
          title TEXT,
          file TEXT,
          description TEXT,
          versions INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'ongoing',
          status_by TEXT NOT NULL DEFAULT 'auto',
          status_note TEXT,
          status_at INTEGER,
          pr TEXT,
          archived_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_mocks_updated ON mocks(updated_at);
      `);
    }),
  },
  {
    id: 35,
    name: "add_subagent_model_to_sessions",
    up: atomic((db) => {
      // The sub-agents' model (a Claude alias, CLAUDE_CODE_SUBAGENT_MODEL
      // at launch); NULL: the same as the session's (lib/claude-models.ts)
      addColumnIfMissing(db, "sessions", "subagent_model", "TEXT");
    }),
  },
  {
    id: 36,
    name: "add_subagent_own_first_to_sessions",
    up: atomic((db) => {
      // 1: an agent type that names its own model keeps it (Claude Code's
      // default); NULL/0: the sub-agents' model applies to every agent
      // (CLAUDE_CODE_SUBAGENT_MODEL_FORCE at launch)
      addColumnIfMissing(db, "sessions", "subagent_own_first", "INTEGER");
    }),
  },
  {
    id: 37,
    name: "add_machines_table",
    up: atomic((db) => {
      // Linked machines (lib/link): another AgentOS that dials out to this
      // one. public_key is the machine's Ed25519 key (raw, base64url);
      // status pending|approved; times in epoch ms
      db.exec(`
        CREATE TABLE IF NOT EXISTS machines (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          public_key TEXT NOT NULL UNIQUE,
          status TEXT NOT NULL DEFAULT 'pending',
          platform TEXT,
          sha TEXT,
          signed_in_as TEXT,
          created_at INTEGER NOT NULL,
          approved_at INTEGER,
          last_seen INTEGER
        );
      `);
    }),
  },
  {
    id: 38,
    name: "add_machines_agents",
    up: atomic((db) => {
      // 1: sessions on this server may use the machine through AgentOS's
      // tools (start and drive sessions there). Off until the user says so
      db.exec(`ALTER TABLE machines ADD COLUMN agents INTEGER NOT NULL DEFAULT 0`);
    }),
  },
  {
    id: 39,
    name: "add_session_moved_columns",
    up: atomic((db) => {
      // Continue on another machine (lib/session-move.ts): JSON MovedTo on
      // the settled row it left, JSON MovedFrom on the one that took over
      addColumnIfMissing(db, "sessions", "moved_to", "TEXT");
      addColumnIfMissing(db, "sessions", "moved_from", "TEXT");
    }),
  },
  {
    id: 40,
    name: "add_machines_up_columns",
    up: atomic((db) => {
      // The machine-to-server channel (lib/link/up.ts). uses_hub 1: the
      // machine's sessions may use this server; backup 1: it may keep
      // copies of its sessions here; caps: JSON string[] from its last
      // hello. Both switches off until the user says so
      addColumnIfMissing(db, "machines", "uses_hub", "INTEGER NOT NULL DEFAULT 0");
      addColumnIfMissing(db, "machines", "backup", "INTEGER NOT NULL DEFAULT 0");
      addColumnIfMissing(db, "machines", "caps", "TEXT");
    }),
  },
  {
    id: 41,
    name: "add_started_by_and_machine_actions",
    up: atomic((db) => {
      // JSON StartedBy (lib/session-started-by.ts): a session that a
      // session on another machine started, and how far along the chain
      addColumnIfMissing(db, "sessions", "started_by", "TEXT");
      // What sessions on a linked machine did here (lib/link/machine-actions.ts)
      db.exec(`
        CREATE TABLE IF NOT EXISTS machine_actions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          machine_id TEXT NOT NULL,
          machine_name TEXT NOT NULL,
          action TEXT NOT NULL,
          target_session_id TEXT,
          target_name TEXT,
          target_machine_id TEXT,
          detail TEXT,
          allowed INTEGER NOT NULL,
          at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_machine_actions_machine ON machine_actions(machine_id, at);
      `);
    }),
  },
  {
    id: 42,
    name: "add_machine_backups",
    up: atomic((db) => {
      // Copies of a linked machine's sessions kept here (lib/backup). The
      // files are under $AGENT_OS_HOME/backups/<machine_id>; a row changes
      // only when a copy is committed. state: current | taking | taken.
      // orphan 1: its machine was removed before it confirmed the pause
      db.exec(`
        CREATE TABLE IF NOT EXISTS machine_backups (
          machine_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          machine_name TEXT NOT NULL,
          name TEXT NOT NULL,
          project_name TEXT,
          claude_session_id TEXT NOT NULL,
          manifest TEXT NOT NULL,
          repo_key TEXT,
          head TEXT,
          snapshot_commit TEXT,
          snapshot_tree TEXT,
          file_gen INTEGER NOT NULL DEFAULT 0,
          file_bytes INTEGER NOT NULL DEFAULT 0,
          has_settings INTEGER NOT NULL DEFAULT 0,
          copied_at INTEGER NOT NULL,
          last_active_at INTEGER,
          state TEXT NOT NULL DEFAULT 'current',
          take_id TEXT,
          taken_at INTEGER,
          machine_paused_at INTEGER,
          ahead TEXT,
          orphan INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (machine_id, session_id)
        );
        CREATE INDEX IF NOT EXISTS idx_machine_backups_session ON machine_backups(session_id);
      `);
    }),
  },
  {
    id: 43,
    name: "add_backup_departures",
    up: atomic((db) => {
      // A session that moved away from a machine (lib/link/move.ts): a copy
      // from that machine still on its way must not land after the move
      db.exec(`
        CREATE TABLE IF NOT EXISTS backup_departures (
          machine_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          at INTEGER NOT NULL,
          PRIMARY KEY (machine_id, session_id)
        );
      `);
    }),
  },
  {
    id: 44,
    name: "add_machine_share",
    up: atomic((db) => {
      // Which of this server's sessions a linked machine gets copies of
      // (lib/backup/share.ts): JSON { level, projects }
      addColumnIfMissing(db, "machines", "share", "TEXT");
    }),
  },
  {
    id: 45,
    name: "add_machine_jobs",
    up: atomic((db) => {
      // Jobs a chat hands to another machine (lib/jobs). role 'sent': asked
      // from here, machine_id is the machine that runs it. role 'run': runs
      // here, machine_id is who asked
      db.exec(`
        CREATE TABLE IF NOT EXISTS machine_jobs (
          id TEXT PRIMARY KEY,
          role TEXT NOT NULL,
          machine_id TEXT NOT NULL,
          origin_session TEXT,
          origin_name TEXT,
          project_id TEXT,
          title TEXT NOT NULL,
          task TEXT NOT NULL,
          state TEXT NOT NULL,
          step TEXT,
          question TEXT,
          job_session TEXT,
          repo TEXT,
          folder TEXT,
          cache TEXT,
          code TEXT,
          result TEXT,
          changed TEXT,
          error TEXT,
          via TEXT,
          created_at INTEGER NOT NULL,
          started_at INTEGER,
          ended_at INTEGER,
          remove_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_machine_jobs_state ON machine_jobs(role, state);
        CREATE INDEX IF NOT EXISTS idx_machine_jobs_origin ON machine_jobs(origin_session, created_at);
      `);
    }),
  },
  {
    id: 46,
    name: "add_job_rule_to_projects",
    up: (db) => {
      // When a project's chats send work to another machine, and what they
      // do when it is off (lib/jobs/types.ts JobRule, JSON; NULL: the default)
      db.exec(`ALTER TABLE projects ADD COLUMN job_rule TEXT`);
    },
  },
  {
    id: 47,
    name: "add_machines_agents_raw",
    up: (db) => {
      // 1: sessions on this server may also open a terminal on the machine
      // and reach its files (lib/link/agent-routes.ts). Off for every
      // machine, existing ones included, until the user turns it on
      addColumnIfMissing(db, "machines", "agents_raw", "INTEGER NOT NULL DEFAULT 0");
    },
  },
  {
    id: 48,
    name: "add_signed_in_devices",
    up: atomic((db) => {
      // One row per sign-in (lib/devices.ts); the session cookie carries
      // its id. Times in ms. ended_at: signed out, its cookie refused.
      // legacy_hash: a cookie from before devices, adopted by its hash.
      // Rows go once their cookie has expired.
      db.exec(`
        CREATE TABLE IF NOT EXISTS auth_devices (
          id TEXT PRIMARY KEY,
          sub TEXT NOT NULL,
          label TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          last_seen_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          ended_at INTEGER,
          legacy_hash TEXT UNIQUE
        );
      `);
    }),
  },
  {
    id: 49,
    name: "add_machines_identity_seen",
    up: (db) => {
      // When the machine last said, on a link this server proved itself on,
      // that it holds this server's identity (lib/link/hub-pin.ts); ms.
      // NULL: never. Shown only: a machine that did and now doesn't
      addColumnIfMissing(db, "machines", "identity_seen", "INTEGER");
    },
  },
  {
    id: 50,
    name: "add_command_runs",
    up: atomic((db) => {
      // Command runs (lib/commands): one shell command a machine runs by
      // itself in a throwaway copy of a chat's code. A kind of machine_jobs
      // row ('agent': a Claude job, as before; 'command'), riding the same
      // transport. Only adds: an older AgentOS reads every row as before
      addColumnIfMissing(db, "machine_jobs", "kind", "TEXT NOT NULL DEFAULT 'agent'");
      addColumnIfMissing(db, "machine_jobs", "command", "TEXT");
      // JSON { kind: 'session' | 'project', id, name }: whose code ('sent')
      addColumnIfMissing(db, "machine_jobs", "code_from", "TEXT");
      addColumnIfMissing(db, "machine_jobs", "exit_code", "INTEGER");
      addColumnIfMissing(db, "machine_jobs", "end_reason", "TEXT");
      addColumnIfMissing(db, "machine_jobs", "limit_ms", "INTEGER");
      // JSON CommandLogMeta: what is known of its output (lib/commands/types.ts)
      addColumnIfMissing(db, "machine_jobs", "log_meta", "TEXT");
      // 1: chats on this server may run commands there without asking.
      // Off for every machine until the user turns it on
      addColumnIfMissing(db, "machines", "commands", "INTEGER NOT NULL DEFAULT 0");
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_machine_jobs_kind ON machine_jobs(role, kind, state)`
      );
    }),
  },
  {
    id: 55,
    name: "add_session_marks",
    up: (db) => {
      // The owner's marks on a session (lib/attention/store.ts), keyed on
      // the server whose page the owner looks at. machine_id: '' this
      // server's own session, 'hub' the hub's (on a linked machine's own
      // server), 'm_…' a linked machine's. Times in ms. pinned_at is for
      // machine keys only: this server's pins stay in sessions.pinned_order
      db.exec(`
        CREATE TABLE IF NOT EXISTS session_marks (
          machine_id TEXT NOT NULL DEFAULT '',
          session_id TEXT NOT NULL,
          seen_at INTEGER,
          unread_at INTEGER,
          event_at INTEGER,
          event_kind TEXT,
          asking INTEGER NOT NULL DEFAULT 0,
          snoozed_at INTEGER,
          snooze_until INTEGER,
          pinned_at INTEGER,
          note TEXT,
          note_at INTEGER,
          touched_at INTEGER NOT NULL,
          PRIMARY KEY (machine_id, session_id)
        );
        CREATE INDEX IF NOT EXISTS idx_session_marks_touched ON session_marks(touched_at);
      `);
    },
  },
  {
    id: 56,
    name: "add_pinned_messages",
    up: (db) => {
      // Messages the owner pinned in a chat, by the transcript entry's uuid
      db.exec(`
        CREATE TABLE IF NOT EXISTS pinned_messages (
          machine_id TEXT NOT NULL DEFAULT '',
          session_id TEXT NOT NULL,
          item_id TEXT NOT NULL,
          role TEXT NOT NULL,
          excerpt TEXT NOT NULL,
          item_ts TEXT,
          pinned_at INTEGER NOT NULL,
          PRIMARY KEY (machine_id, session_id, item_id)
        );
      `);
    },
  },
  {
    id: 60,
    name: "run_page",
    up: atomic((db) => {
      // The run page (Labs' Runs): only adds, so an older AgentOS reads
      // every row as before.
      // JSON string[]: the files a command run keeps when it ends (lib/commands/keep.ts)
      addColumnIfMissing(db, "machine_jobs", "keep", "TEXT");
      // JSON: what was kept, as the machine that made them says
      addColumnIfMissing(db, "machine_jobs", "kept", "TEXT");
      // When its code set off, and when the machine began to set it up (ms)
      addColumnIfMissing(db, "machine_jobs", "sent_at", "INTEGER");
      addColumnIfMissing(db, "machine_jobs", "setup_at", "INTEGER");
      // queue | send | setup | run: where a run ended
      addColumnIfMissing(db, "machine_jobs", "end_stage", "TEXT");
      // When its end was told to the user (lib/runs/notify.ts); once per run
      addColumnIfMissing(db, "machine_jobs", "notified_at", "INTEGER");
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_machine_jobs_kind_machine ON machine_jobs(kind, machine_id, created_at)`
      );
    }),
  },
  {
    id: 61,
    name: "run_end_signal",
    up: atomic((db) => {
      // The signal that ended a command run ("SIGKILL"), when one did
      addColumnIfMissing(db, "machine_jobs", "end_signal", "TEXT");
    }),
  },
  {
    id: 62,
    name: "add_hub_snoozes",
    up: atomic((db) => {
      // A linked machine: the snoozes its proven hub gave for this machine's
      // sessions (lib/attention/store.ts), apart from the owner's own here.
      // until: null for "until I end it"; a row lapses by itself after it
      db.exec(`
        CREATE TABLE IF NOT EXISTS hub_snoozes (
          hub_host TEXT NOT NULL,
          session_id TEXT NOT NULL,
          until INTEGER,
          received_at INTEGER NOT NULL,
          PRIMARY KEY (hub_host, session_id)
        );
      `);
    }),
  },
  {
    id: 80,
    name: "pipelines",
    up: atomic((db) => {
      // Saved pipelines (lib/pipelines): the files live in the project; the
      // owner's approvals, what chats saved through AgentOS and the runs
      // live here only, never in the project
      db.exec(`
        CREATE TABLE IF NOT EXISTS pipeline_runs (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          file TEXT NOT NULL,
          number INTEGER NOT NULL,
          name TEXT NOT NULL,
          hash TEXT NOT NULL,
          text TEXT NOT NULL,
          machine_id TEXT NOT NULL,
          code_from TEXT NOT NULL,
          via TEXT NOT NULL,
          origin_session TEXT,
          origin_name TEXT,
          allowed_by TEXT NOT NULL,
          state TEXT NOT NULL,
          end_reason TEXT,
          error TEXT,
          failed_step INTEGER,
          created_at INTEGER NOT NULL,
          ended_at INTEGER,
          again_of TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_pipeline_runs_file ON pipeline_runs(project_id, file, created_at);
        CREATE INDEX IF NOT EXISTS idx_pipeline_runs_state ON pipeline_runs(state);
        CREATE TABLE IF NOT EXISTS pipeline_steps (
          run_id TEXT NOT NULL,
          idx INTEGER NOT NULL,
          cmd_id TEXT,
          state TEXT NOT NULL,
          error TEXT,
          started_at INTEGER,
          ended_at INTEGER,
          PRIMARY KEY (run_id, idx)
        );
        CREATE INDEX IF NOT EXISTS idx_pipeline_steps_cmd ON pipeline_steps(cmd_id);
        CREATE TABLE IF NOT EXISTS pipeline_approvals (
          project_id TEXT NOT NULL,
          file TEXT NOT NULL,
          hash TEXT NOT NULL,
          text TEXT NOT NULL,
          approved_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, file, hash)
        );
        CREATE TABLE IF NOT EXISTS pipeline_writes (
          project_id TEXT NOT NULL,
          file TEXT NOT NULL,
          hash TEXT NOT NULL,
          session_id TEXT NOT NULL,
          written_at INTEGER NOT NULL,
          PRIMARY KEY (project_id, file, hash, session_id)
        );
      `);
    }),
  },
  {
    id: 81,
    name: "pipelines-2",
    up: atomic((db) => {
      // Saved pipelines, second slice (lib/pipelines/space*.ts): one copy of
      // the code per pipeline run, run again from a step, a machine's own
      // projects. Null on older rows: they behave as before
      db.exec(`
        ALTER TABLE pipeline_runs ADD COLUMN home TEXT;
        ALTER TABLE pipeline_runs ADD COLUMN project_name TEXT;
        ALTER TABLE pipeline_runs ADD COLUMN space TEXT;
        ALTER TABLE pipeline_runs ADD COLUMN from_step INTEGER;
        ALTER TABLE pipeline_runs ADD COLUMN space_until INTEGER;
        ALTER TABLE pipeline_runs ADD COLUMN space_told INTEGER;
        ALTER TABLE pipeline_runs ADD COLUMN space_taken TEXT;
        ALTER TABLE pipeline_steps ADD COLUMN name TEXT;
        ALTER TABLE pipeline_steps ADD COLUMN carried_cmd TEXT;
        CREATE TABLE IF NOT EXISTS pipeline_spaces (
          id TEXT PRIMARY KEY,
          made_by TEXT NOT NULL,
          make_cmd TEXT,
          role TEXT NOT NULL,
          state TEXT NOT NULL,
          key TEXT NOT NULL,
          cwd TEXT,
          repo TEXT,
          cache TEXT,
          created_at INTEGER NOT NULL,
          used_at INTEGER,
          ended_at INTEGER,
          keep_until INTEGER,
          bytes INTEGER
        );
        CREATE TABLE IF NOT EXISTS pipeline_space_steps (
          cmd_id TEXT PRIMARY KEY,
          space_id TEXT NOT NULL,
          mode TEXT NOT NULL,
          idx INTEGER NOT NULL,
          from_space TEXT,
          home INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_pipeline_space_steps_space ON pipeline_space_steps(space_id);
      `);
    }),
  },
  {
    id: 82,
    name: "pr-autofix",
    up: atomic((db) => {
      // Auto-fix failing checks (lib/pulls/autofix*.ts): one row per pull
      // request the owner turned it on for. tried: the head commits already
      // sent (JSON), so a commit is never sent twice, restarts included
      db.exec(`
        CREATE TABLE IF NOT EXISTS pr_autofix (
          repo TEXT NOT NULL,
          number INTEGER NOT NULL,
          session_id TEXT NOT NULL,
          on_at INTEGER,
          state TEXT NOT NULL,
          tries INTEGER NOT NULL DEFAULT 0,
          tried TEXT NOT NULL DEFAULT '[]',
          last_at INTEGER,
          why TEXT,
          stop_kind TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (repo, number)
        );
      `);
    }),
  },
  {
    id: 83,
    name: "create_todos",
    up: atomic((db) => {
      // Labs' To-dos (lib/todos): one record per thing the owner wants
      // done. state is what is stored (todo, started, done); Working, Needs
      // you and Review are read off the linked chat, never stored.
      // created_by: 'you' or 'chat' (then the chat's id and name at the
      // time). session_target: 'hub' or the linked machine it started on
      db.exec(`
        CREATE TABLE IF NOT EXISTS todos (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          notes TEXT NOT NULL DEFAULT '',
          project_id TEXT,
          project_name TEXT,
          machine TEXT,
          state TEXT NOT NULL DEFAULT 'todo',
          created_by TEXT NOT NULL DEFAULT 'you',
          created_by_session TEXT,
          created_by_name TEXT,
          edited_by_session TEXT,
          edited_by_name TEXT,
          edited_at INTEGER,
          session_id TEXT,
          session_target TEXT,
          session_name TEXT,
          started_at INTEGER,
          done_at INTEGER,
          close_asked_at INTEGER,
          close_asked_by TEXT,
          position REAL NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_todos_state ON todos(state, position);
      `);
    }),
  },
  {
    id: 84,
    name: "create_approval_log",
    up: atomic((db) => {
      // Phone approval, slice 0 (lib/owner-approval/log.ts): owner-only
      // changes that will ask for the owner's phone, recorded only while
      // Labs' phoneApprovalLog is on. at: ms since the epoch; summary: the
      // plain words of the action's template; device: the asking device's
      // label; outcome: what the existing guard decided (allowed, refused).
      // Never a body or a secret. The newest 2,000 rows are kept
      db.exec(`
        CREATE TABLE IF NOT EXISTS approval_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER NOT NULL,
          kind TEXT NOT NULL,
          summary TEXT NOT NULL,
          device TEXT,
          outcome TEXT NOT NULL CHECK (outcome IN ('allowed', 'refused'))
        );
        CREATE INDEX IF NOT EXISTS idx_approval_log_at ON approval_log(at);
      `);
    }),
  },
  {
    // 84 is another change's; the runner takes the ids in any order
    id: 85,
    name: "create_automations_and_goals",
    up: atomic((db) => {
      // Labs' Automations and goals (lib/automations, lib/goals).
      // automations: a saved recipe the owner made. schedule is JSON
      // (lib/automations/rules.ts Schedule); target 'hub' or a linked
      // machine's id; permission 'manual' or 'acceptEdits', never Full
      // access. next_run_at: the slot it waits for; running_at: a start in
      // flight (one at a time); wait_why: why a due run is waiting
      // automation_runs: one row per run, scheduled or run now
      // goals: one chat's goal and its hard limits; turns_sent is written
      // before a turn is typed, so a restart never sends one twice
      db.exec(`
        CREATE TABLE IF NOT EXISTS automations (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          prompt TEXT NOT NULL,
          target TEXT NOT NULL DEFAULT 'hub',
          project_id TEXT,
          project_name TEXT,
          schedule TEXT NOT NULL,
          permission TEXT NOT NULL DEFAULT 'manual',
          enabled INTEGER NOT NULL DEFAULT 0,
          next_run_at INTEGER,
          running_at INTEGER,
          wait_why TEXT,
          failures INTEGER NOT NULL DEFAULT 0,
          paused_why TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS automation_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          automation_id TEXT NOT NULL,
          via TEXT NOT NULL,
          due_at INTEGER,
          started_at INTEGER NOT NULL,
          ended_at INTEGER,
          state TEXT NOT NULL,
          target TEXT NOT NULL,
          session_id TEXT,
          session_name TEXT,
          line TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_automation_runs_auto
          ON automation_runs(automation_id, started_at);
        CREATE INDEX IF NOT EXISTS idx_automation_runs_started
          ON automation_runs(started_at);
        CREATE TABLE IF NOT EXISTS goals (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          text TEXT NOT NULL,
          max_turns INTEGER NOT NULL,
          max_ms INTEGER NOT NULL,
          usage_ceiling INTEGER NOT NULL,
          state TEXT NOT NULL DEFAULT 'active',
          turns_sent INTEGER NOT NULL DEFAULT 0,
          last_sent_at INTEGER,
          resumed_at INTEGER,
          started_at INTEGER NOT NULL,
          ended_at INTEGER,
          stop_kind TEXT,
          why TEXT,
          dismissed INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_goals_session ON goals(session_id, started_at);
        CREATE INDEX IF NOT EXISTS idx_goals_state ON goals(state);
      `);
    }),
  },
  {
    id: 86,
    name: "create_coordinator_plans",
    up: atomic((db) => {
      // Labs' Coordinator chats (lib/coordinator). coordinator_plans: one
      // coordinator chat's plan; slots 1-4 workers at a time; state
      // 'running', 'done' or 'stopped'; paused stops new starts only;
      // starts counts the workers started (capped). coordinator_tasks: the
      // plan's tasks in order; machine NULL is this server, else a linked
      // machine's id; depends_on a JSON array of task ids above it; state
      // 'queued', 'working', 'needs_you', 'done' or 'stopped'; started_at
      // is written before the worker is started, so a restart never starts
      // one twice
      db.exec(`
        CREATE TABLE IF NOT EXISTS coordinator_plans (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          project_id TEXT,
          title TEXT NOT NULL,
          slots INTEGER NOT NULL DEFAULT 2,
          paused INTEGER NOT NULL DEFAULT 0,
          state TEXT NOT NULL DEFAULT 'running',
          why TEXT,
          starts INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_coordinator_plans_session
          ON coordinator_plans(session_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_coordinator_plans_state
          ON coordinator_plans(state);
        CREATE TABLE IF NOT EXISTS coordinator_tasks (
          id TEXT PRIMARY KEY,
          plan_id TEXT NOT NULL,
          position INTEGER NOT NULL,
          title TEXT NOT NULL,
          task_text TEXT NOT NULL,
          machine TEXT,
          depends_on TEXT NOT NULL DEFAULT '[]',
          state TEXT NOT NULL DEFAULT 'queued',
          worker_session_id TEXT,
          worker_name TEXT,
          line TEXT,
          result TEXT,
          started_at INTEGER,
          ended_at INTEGER,
          state_at INTEGER NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_coordinator_tasks_plan
          ON coordinator_tasks(plan_id, position);
        CREATE INDEX IF NOT EXISTS idx_coordinator_tasks_worker
          ON coordinator_tasks(worker_session_id);
      `);
    }),
  },
  {
    id: 87,
    name: "create_usage_tables",
    up: atomic((db) => {
      // Labs' Usage (lib/usage). usage_hourly: Claude Code's token counts
      // from its transcripts, summed per UTC hour (ms), the chat's folder,
      // the model and the chat (Claude Code's session id, so chats can be
      // counted once over any range). Never any text of a chat.
      // usage_files: how far each transcript has been read (offset in
      // bytes, size and mtime as last seen) and the last few message ids
      // counted (recent, JSON), so a message written twice counts once
      db.exec(`
        CREATE TABLE IF NOT EXISTS usage_hourly (
          hour INTEGER NOT NULL,
          cwd TEXT NOT NULL,
          model TEXT NOT NULL,
          chat TEXT NOT NULL,
          input INTEGER NOT NULL DEFAULT 0,
          output INTEGER NOT NULL DEFAULT 0,
          cache_read INTEGER NOT NULL DEFAULT 0,
          cache_write INTEGER NOT NULL DEFAULT 0,
          cache_write_1h INTEGER NOT NULL DEFAULT 0,
          messages INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (hour, cwd, model, chat)
        );
        CREATE INDEX IF NOT EXISTS idx_usage_hourly_hour
          ON usage_hourly(hour);
        CREATE TABLE IF NOT EXISTS usage_files (
          path TEXT PRIMARY KEY,
          size INTEGER NOT NULL,
          mtime INTEGER NOT NULL,
          offset INTEGER NOT NULL,
          recent TEXT NOT NULL DEFAULT '[]',
          seen_at INTEGER NOT NULL
        );
      `);
    }),
  },
  {
    id: 88,
    name: "create_owner_keys_and_challenges",
    up: atomic((db) => {
      // Phone approval, slice 1 (lib/owner-approval/store.ts).
      // owner_keys: the owner's enrolled iPhone keys. id: the first 16 bytes
      // of SHA-256 of the raw point, hex; public_key: the P-256 key as the
      // iPhone's SecKeyCopyExternalRepresentation gives it (X9.63
      // uncompressed, 65 bytes: 0x04, x, y), base64; test: enrolled by
      // scripts/approval-test-sign.mjs under AGENTOS_APPROVAL_TEST_KEY=1;
      // approved_by: the key that signed for it, null for the owner's
      // sign-in only (the first key, or any while the mode is off).
      // Public keys only: nothing here is secret.
      // approval_challenges: one per Tier A request held for the phone.
      // canonical: the exact bytes signed (lib/owner-approval/canonical.ts)
      // as UTF-8; status pending -> approved -> spent, or denied/expired.
      // owner_approval_state: the one row of the mode, off or on.
      // approval_log gains the steps of an approval and the key that signed:
      // SQLite can't change a CHECK, so it is copied to a new table
      db.exec(`
        CREATE TABLE IF NOT EXISTS owner_keys (
          id TEXT PRIMARY KEY,
          public_key TEXT NOT NULL UNIQUE,
          device_name TEXT NOT NULL,
          test INTEGER NOT NULL DEFAULT 0,
          approved_by TEXT,
          created_at INTEGER NOT NULL,
          last_used_at INTEGER,
          revoked_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS approval_challenges (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          canonical TEXT NOT NULL,
          status TEXT NOT NULL CHECK (status IN
            ('pending', 'approved', 'denied', 'expired', 'spent')),
          key_id TEXT,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          decided_at INTEGER,
          spent_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_approval_challenges_status
          ON approval_challenges(status, expires_at);
        CREATE TABLE IF NOT EXISTS owner_approval_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          mode TEXT NOT NULL CHECK (mode IN ('off', 'on')),
          changed_at INTEGER NOT NULL
        );
        CREATE TABLE approval_log_v2 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER NOT NULL,
          kind TEXT NOT NULL,
          summary TEXT NOT NULL,
          device TEXT,
          outcome TEXT NOT NULL CHECK (outcome IN ('allowed', 'refused',
            'asked', 'approved', 'denied', 'expired', 'spent', 'enrolled',
            'revoked', 'mode')),
          key_id TEXT
        );
        INSERT INTO approval_log_v2 (id, at, kind, summary, device, outcome)
          SELECT id, at, kind, summary, device, outcome FROM approval_log;
        DROP TABLE approval_log;
        ALTER TABLE approval_log_v2 RENAME TO approval_log;
        CREATE INDEX IF NOT EXISTS idx_approval_log_at ON approval_log(at);
      `);
    }),
  },
  {
    id: 89,
    name: "create_coordinator_delivered",
    up: atomic((db) => {
      // Labs' Coordinator chats, the Library (lib/coordinator).
      // coordinator_delivered: what a plan's worker chat sent with the
      // deliver tool, one row per version; kind 'page' (ref: its https
      // link), 'note' (ref: its text) or 'file' (kept_id; not written yet);
      // title_key is the title folded, so the same title from the same task
      // is the next version. coordinator_tasks.seen_at: the last time its
      // worker could be read, so a worker on a linked machine that is gone
      // there stops instead of working forever
      db.exec(`
        CREATE TABLE IF NOT EXISTS coordinator_delivered (
          id TEXT PRIMARY KEY,
          plan_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('page', 'file', 'note')),
          title TEXT NOT NULL,
          title_key TEXT NOT NULL,
          version INTEGER NOT NULL,
          ref TEXT,
          kept_id TEXT,
          created_at INTEGER NOT NULL,
          UNIQUE (task_id, title_key, version)
        );
        CREATE INDEX IF NOT EXISTS idx_coordinator_delivered_plan
          ON coordinator_delivered(plan_id, created_at);
      `);
      const cols = db
        .prepare(`PRAGMA table_info(coordinator_tasks)`)
        .all() as { name: string }[];
      if (!cols.some((c) => c.name === "seen_at"))
        db.exec(`ALTER TABLE coordinator_tasks ADD COLUMN seen_at INTEGER`);
    }),
  },
  {
    id: 90,
    name: "create_approval_resets",
    up: atomic((db) => {
      // Phone approval, lost-phone recovery (lib/owner-approval/reset.ts).
      // approval_resets: one row per reset the owner started; state
      // pending -> cancelled or done, decided from the stored times, never a
      // timer. At most one pending (the partial unique index). notice_*_at:
      // when each notice was claimed (start, halfway, the last hour, done),
      // so each goes out once. approval_log gains the outcome 'reset':
      // SQLite can't change a CHECK, so it is copied to a new table
      db.exec(`
        CREATE TABLE IF NOT EXISTS approval_resets (
          id TEXT PRIMARY KEY,
          started_at INTEGER NOT NULL,
          completes_at INTEGER NOT NULL,
          started_by TEXT,
          state TEXT NOT NULL CHECK (state IN ('pending', 'cancelled', 'done')),
          cancelled_by TEXT,
          cancelled_at INTEGER,
          done_at INTEGER,
          notice_start_at INTEGER,
          notice_half_at INTEGER,
          notice_hour_at INTEGER,
          notice_done_at INTEGER
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_approval_resets_pending
          ON approval_resets(state) WHERE state = 'pending';
        CREATE INDEX IF NOT EXISTS idx_approval_resets_started
          ON approval_resets(started_at);
        CREATE TABLE approval_log_v3 (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at INTEGER NOT NULL,
          kind TEXT NOT NULL,
          summary TEXT NOT NULL,
          device TEXT,
          outcome TEXT NOT NULL CHECK (outcome IN ('allowed', 'refused',
            'asked', 'approved', 'denied', 'expired', 'spent', 'enrolled',
            'revoked', 'mode', 'reset')),
          key_id TEXT
        );
        INSERT INTO approval_log_v3 (id, at, kind, summary, device, outcome,
            key_id)
          SELECT id, at, kind, summary, device, outcome, key_id
          FROM approval_log;
        DROP TABLE approval_log;
        ALTER TABLE approval_log_v3 RENAME TO approval_log;
        CREATE INDEX IF NOT EXISTS idx_approval_log_at ON approval_log(at);
      `);
    }),
  },
  {
    id: 91,
    name: "create_sim_chat_grants",
    up: atomic((db) => {
      // Which simulator the owner let one chat use on one linked Mac
      // (lib/sim/chat-grants.ts). kind 'temp': a throwaway AgentOS made on
      // that Mac for this chat, named temp_name, deleted when the grant
      // ends; 'device': one of the owner's own. state 'making' (the Mac was
      // asked to make it, no answer yet), 'active', or 'ending' (it is to
      // be deleted; kept until the Mac says it is gone). At most one
      // making or active row per session and Mac (the code keeps it so)
      db.exec(`
        CREATE TABLE IF NOT EXISTS sim_chat_grants (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          machine_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('temp', 'device')),
          udid TEXT,
          device_name TEXT NOT NULL,
          device_type TEXT,
          temp_name TEXT,
          state TEXT NOT NULL CHECK (state IN ('making', 'active', 'ending')),
          created_at INTEGER NOT NULL,
          last_used_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sim_chat_grants_session
          ON sim_chat_grants(session_id, machine_id);
      `);
    }),
  },
  {
    id: 92,
    name: "add_owner_keys_platform_and_mac_requests",
    up: atomic((db) => {
      // Phone approval, the Mac as a second approver
      // (lib/owner-approval/mac-link.ts). owner_keys.platform says what holds
      // the key, 'iphone' (every key before this) or 'mac' (the AgentOS Mac
      // app), so Settings can name it; owner_keys.machine_id: the linked
      // machine a Mac key was asked for over the link, the only machine that
      // may use it there. approval_mac_requests: a linked Mac asking to be
      // added (public key and name only), one per machine, never usable
      // until the owner adds it; gone after 24 hours
      const cols = db.prepare(`PRAGMA table_info(owner_keys)`).all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "platform"))
        db.exec(
          `ALTER TABLE owner_keys ADD COLUMN platform TEXT NOT NULL DEFAULT 'iphone'
             CHECK (platform IN ('iphone', 'mac'))`
        );
      if (!cols.some((c) => c.name === "machine_id"))
        db.exec(`ALTER TABLE owner_keys ADD COLUMN machine_id TEXT`);
      db.exec(`
        CREATE TABLE IF NOT EXISTS approval_mac_requests (
          machine_id TEXT PRIMARY KEY,
          key_id TEXT NOT NULL,
          public_key TEXT NOT NULL,
          device_name TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        );
      `);
    }),
  },
  {
    id: 94,
    name: "coordinator_worktrees_files_answers",
    up: atomic((db) => {
      // Labs' Coordinator chats, slice 3 (lib/coordinator).
      // coordinator_tasks.isolate: 1 its worker gets its own git worktree,
      // 0 never, NULL decided when it starts. coordinator_worktrees: the
      // worktree a task's worker was given (branch coord/<plan>/<task>);
      // state 'active' while its plan exists, 'kept' once the plan was
      // deleted but the worktree held work (why says what), until the
      // owner removes it. coordinator_delivered gains size and file_type for
      // a delivered file (kept_id names its copy in the plan's file store).
      // coordinator_answers: the owner's answers to a worker from the Work
      // panel: the question's one line and the label chosen, nothing more
      const cols = db
        .prepare(`PRAGMA table_info(coordinator_tasks)`)
        .all() as { name: string }[];
      if (!cols.some((c) => c.name === "isolate"))
        db.exec(`ALTER TABLE coordinator_tasks ADD COLUMN isolate INTEGER`);
      const dcols = db
        .prepare(`PRAGMA table_info(coordinator_delivered)`)
        .all() as { name: string }[];
      if (!dcols.some((c) => c.name === "size"))
        db.exec(`ALTER TABLE coordinator_delivered ADD COLUMN size INTEGER`);
      if (!dcols.some((c) => c.name === "file_type"))
        db.exec(`ALTER TABLE coordinator_delivered ADD COLUMN file_type TEXT`);
      db.exec(`
        CREATE TABLE IF NOT EXISTS coordinator_worktrees (
          id TEXT PRIMARY KEY,
          plan_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          plan_title TEXT NOT NULL,
          task_id TEXT NOT NULL,
          task_title TEXT NOT NULL,
          repo_path TEXT NOT NULL,
          path TEXT NOT NULL,
          branch TEXT NOT NULL,
          base_commit TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('active', 'kept')),
          why TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_coordinator_worktrees_plan
          ON coordinator_worktrees(plan_id);
        CREATE INDEX IF NOT EXISTS idx_coordinator_worktrees_session
          ON coordinator_worktrees(session_id, state);
        CREATE TABLE IF NOT EXISTS coordinator_answers (
          id TEXT PRIMARY KEY,
          plan_id TEXT NOT NULL,
          task_id TEXT NOT NULL,
          question TEXT NOT NULL,
          choice TEXT NOT NULL,
          at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_coordinator_answers_plan
          ON coordinator_answers(plan_id, at);
      `);
    }),
  },
  {
    id: 95,
    name: "add_ai_accounts",
    up: atomic((db) => {
      // Labs' "Several AI accounts" (lib/ai-accounts). ai_accounts: one
      // Claude config folder per sign-in. id is a slug made here, never a
      // path from a request; dir is NULL for the default account (Claude's
      // own config, CLAUDE_CONFIG_DIR left as the server has it). signed_in
      // is what the last existence check of the login file said ('yes',
      // 'no' or 'unknown' on macOS, where the login is in the Keychain),
      // signed_in_at when. sessions.ai_account: the chat's account; NULL is
      // the default
      db.exec(`
        CREATE TABLE IF NOT EXISTS ai_accounts (
          id TEXT PRIMARY KEY,
          label TEXT NOT NULL,
          provider TEXT NOT NULL DEFAULT 'claude' CHECK (provider IN ('claude')),
          dir TEXT,
          is_default INTEGER NOT NULL DEFAULT 0,
          signed_in TEXT CHECK (signed_in IN ('yes', 'no', 'unknown')),
          signed_in_at INTEGER,
          created_at INTEGER NOT NULL
        );
      `);
      db.prepare(
        `INSERT OR IGNORE INTO ai_accounts (id, label, provider, dir, is_default, created_at)
         VALUES ('default', 'Default', 'claude', NULL, 1, ?)`
      ).run(Date.now());
      const cols = db.prepare(`PRAGMA table_info(sessions)`).all() as {
        name: string;
      }[];
      if (!cols.some((c) => c.name === "ai_account"))
        db.exec(`ALTER TABLE sessions ADD COLUMN ai_account TEXT`);
    }),
  },
  {
    id: 96,
    name: "pipeline_triggers",
    up: atomic((db) => {
      // Labs' "Pipeline triggers" (lib/pipelines/triggers*.ts): the owner's
      // triggers of a saved pipeline, kept here only, never in the project
      // file. seen: the heads last read (branch or pull request -> commit);
      // pending: commits seen but not run yet. pipeline_trigger_caps: the
      // owner's runs-an-hour for a pipeline. pipeline_runs.source: what
      // started a triggered run (JSON); trigger_counted: its end was counted
      db.exec(`
        CREATE TABLE IF NOT EXISTS pipeline_triggers (
          id TEXT PRIMARY KEY,
          project_id TEXT NOT NULL,
          file TEXT NOT NULL,
          kind TEXT NOT NULL CHECK (kind IN ('schedule', 'push', 'pull_request')),
          spec TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 0,
          armed_at INTEGER,
          next_at INTEGER,
          wait_why TEXT,
          seen TEXT,
          primed INTEGER NOT NULL DEFAULT 0,
          pending TEXT,
          busy_at INTEGER,
          fired_at INTEGER,
          last_run TEXT,
          failures INTEGER NOT NULL DEFAULT 0,
          paused_why TEXT,
          last_line TEXT,
          poll_error TEXT,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pipeline_triggers_file
          ON pipeline_triggers(project_id, file);
        CREATE TABLE IF NOT EXISTS pipeline_trigger_caps (
          project_id TEXT NOT NULL,
          file TEXT NOT NULL,
          per_hour INTEGER NOT NULL,
          PRIMARY KEY (project_id, file)
        );
      `);
      const cols = db.prepare(`PRAGMA table_info(pipeline_runs)`).all() as {
        name: string;
      }[];
      const has = (name: string) => cols.some((c) => c.name === name);
      if (!has("source"))
        db.exec(`ALTER TABLE pipeline_runs ADD COLUMN source TEXT`);
      if (!has("trigger_id"))
        db.exec(`ALTER TABLE pipeline_runs ADD COLUMN trigger_id TEXT`);
      if (!has("trigger_counted"))
        db.exec(
          `ALTER TABLE pipeline_runs ADD COLUMN trigger_counted INTEGER`
        );
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_pipeline_runs_trigger ON pipeline_runs(trigger_id, created_at)`
      );
    }),
  },
  {
    id: 97,
    name: "add_ai_account_reach",
    up: atomic((db) => {
      // Labs' "Several AI accounts", further (lib/ai-accounts). projects.
      // ai_account: the account new chats in the project start on (an id;
      // 'default' names the default outright; NULL names none).
      // sessions.ran_as and machine_jobs.ran_as: JSON RanAs, which account
      // a chat or job the hub started here ran as when the hub named one by
      // its label (lib/ai-accounts/match.ts)
      addColumnIfMissing(db, "projects", "ai_account", "TEXT");
      addColumnIfMissing(db, "sessions", "ran_as", "TEXT");
      addColumnIfMissing(db, "machine_jobs", "ran_as", "TEXT");
    }),
  },
  {
    id: 98,
    name: "todo_numbers_priority_timeline",
    up: atomic((db) => {
      // Labs' To-dos (lib/todos): a short number per project ("#12"),
      // never reused there (todo_counters: the last given per project
      // name, lower case, "" for none); the owner's priority and due day
      // ("YYYY-MM-DD"); and todo_events, what happened to each from now
      // on (lib/todos/types.ts TodoEventKind), kept while the to-do is
      const cols = db.prepare(`PRAGMA table_info(todos)`).all() as {
        name: string;
      }[];
      const has = (name: string) => cols.some((c) => c.name === name);
      if (!has("number"))
        db.exec(`ALTER TABLE todos ADD COLUMN number INTEGER NOT NULL DEFAULT 0`);
      if (!has("priority"))
        db.exec(`ALTER TABLE todos ADD COLUMN priority TEXT NOT NULL DEFAULT 'none'`);
      if (!has("due")) db.exec(`ALTER TABLE todos ADD COLUMN due TEXT`);
      db.exec(`
        CREATE TABLE IF NOT EXISTS todo_counters (
          scope TEXT PRIMARY KEY,
          last INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS todo_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          todo_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          at INTEGER NOT NULL,
          by TEXT NOT NULL,
          detail TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_todo_events_todo ON todo_events(todo_id, at);
      `);
      // The to-dos there are: numbered per project, oldest first
      const rows = db
        .prepare(`SELECT id, project_name FROM todos WHERE number = 0 ORDER BY created_at ASC, id ASC`)
        .all() as { id: string; project_name: string | null }[];
      const last = new Map<string, number>();
      for (const c of db.prepare(`SELECT scope, last FROM todo_counters`).all() as {
        scope: string;
        last: number;
      }[])
        last.set(c.scope, c.last);
      const set = db.prepare(`UPDATE todos SET number = ? WHERE id = ?`);
      for (const row of rows) {
        const scope = (row.project_name ?? "").trim().toLowerCase();
        const n = (last.get(scope) ?? 0) + 1;
        last.set(scope, n);
        set.run(n, row.id);
      }
      const put = db.prepare(
        `INSERT INTO todo_counters (scope, last) VALUES (?, ?)
         ON CONFLICT(scope) DO UPDATE SET last = MAX(last, excluded.last)`
      );
      for (const [scope, n] of last) put.run(scope, n);
    }),
  },
  {
    id: 99,
    name: "automation_notify_and_finish",
    up: atomic((db) => {
      // Labs' Automations (lib/automations). automations.notify: when its
      // runs tell the owner (never | failed | finished | something; 'failed'
      // is what it did before the choice). automation_runs.finished_at and
      // summary: when its chat finished its turn or ended, and the start of
      // its last reply; notified_at: the finish was told (or passed by), once
      addColumnIfMissing(db, "automations", "notify", "TEXT NOT NULL DEFAULT 'failed'");
      addColumnIfMissing(db, "automation_runs", "finished_at", "INTEGER");
      addColumnIfMissing(db, "automation_runs", "summary", "TEXT");
      addColumnIfMissing(db, "automation_runs", "notified_at", "INTEGER");
      db.exec(
        `CREATE INDEX IF NOT EXISTS idx_automation_runs_session ON automation_runs(session_id)`
      );
    }),
  },
  {
    id: 101,
    name: "command_test_reports",
    up: atomic((db) => {
      // Labs' Pipelines: a step's test report (lib/pipelines/junit.ts), on
      // both sides of a command run. JSON TestSummary, or 'none' once
      // looked for and none found; NULL: not looked for yet
      addColumnIfMissing(db, "machine_jobs", "tests", "TEXT");
    }),
  },
  {
    id: 102,
    name: "ask_runs",
    up: atomic((db) => {
      // Labs' Research (lib/asks): a question the owner asked, worked on by
      // one chat here (a leg) or, for compare, several. pick, shown_order
      // and revealed_at are compare's, unused until it is built
      db.exec(`
        CREATE TABLE IF NOT EXISTS ask_runs (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          question TEXT NOT NULL,
          depth TEXT NOT NULL,
          state TEXT NOT NULL,
          error TEXT,
          pick INTEGER,
          shown_order TEXT,
          revealed_at INTEGER,
          folder TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          started_at INTEGER,
          ended_at INTEGER,
          notified_at INTEGER
        );
        CREATE INDEX IF NOT EXISTS idx_ask_runs_state ON ask_runs(state, created_at);
        CREATE TABLE IF NOT EXISTS ask_legs (
          run_id TEXT NOT NULL,
          n INTEGER NOT NULL,
          agent TEXT NOT NULL,
          model TEXT,
          session_id TEXT,
          state TEXT NOT NULL,
          answer TEXT,
          sources INTEGER NOT NULL DEFAULT 0,
          question TEXT,
          error TEXT,
          started_at INTEGER,
          ended_at INTEGER,
          PRIMARY KEY (run_id, n)
        );
      `);
    }),
  },
];

export function runMigrations(db: Database.Database): void {
  // Create migrations tracking table
  db.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  // Get already applied migrations
  const applied = new Set(
    (db.prepare(`SELECT id FROM _migrations`).all() as { id: number }[]).map(
      (r) => r.id
    )
  );

  // Use INSERT OR IGNORE to handle concurrent workers
  const insertMigration = db.prepare(
    `INSERT OR IGNORE INTO _migrations (id, name) VALUES (?, ?)`
  );

  for (const migration of migrations) {
    if (applied.has(migration.id)) continue;

    try {
      migration.up(db);
      const result = insertMigration.run(migration.id, migration.name);
      if (result.changes > 0) {
        console.log(`Migration ${migration.id}: ${migration.name} applied`);
      } else {
        console.log(
          `Migration ${migration.id}: ${migration.name} skipped (concurrent apply)`
        );
      }
    } catch (error) {
      // Some migrations may fail if columns already exist (from old system or concurrent worker)
      // Try to record as applied anyway to prevent re-running
      const errorMsg = error instanceof Error ? error.message : String(error);
      if (
        errorMsg.includes("duplicate column") ||
        errorMsg.includes("already exists")
      ) {
        insertMigration.run(migration.id, migration.name);
        console.log(
          `Migration ${migration.id}: ${migration.name} skipped (already applied)`
        );
      } else {
        console.error(
          `Migration ${migration.id}: ${migration.name} failed:`,
          error
        );
        throw error;
      }
    }
  }
}
