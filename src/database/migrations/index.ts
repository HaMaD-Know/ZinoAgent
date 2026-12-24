/**
 * Ordered schema migrations. Never edit a shipped migration; append a new one.
 * API keys are NOT stored here — only Keychain ids and masked hints.
 */
export interface Migration {
  version: number;
  name: string;
  sql: string[];
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial',
    sql: [
      `CREATE TABLE chat_folders (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL)`,
      `CREATE TABLE chats (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, title_is_auto INTEGER NOT NULL DEFAULT 1,
        folder_id TEXT REFERENCES chat_folders(id) ON DELETE SET NULL,
        pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0,
        model_ref TEXT, settings_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
      `CREATE INDEX idx_chats_updated ON chats(updated_at DESC)`,
      `CREATE TABLE messages (
        id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', reasoning TEXT,
        tool_calls TEXT, tool_call_id TEXT, tool_name TEXT, tool_result TEXT, asset_ids TEXT,
        model_ref TEXT, token_count INTEGER, token_exact INTEGER NOT NULL DEFAULT 0,
        batch_id TEXT, status TEXT NOT NULL DEFAULT 'complete', error TEXT, provider_raw TEXT, created_at INTEGER NOT NULL)`,
      `CREATE INDEX idx_messages_chat ON messages(chat_id, seq)`,
      `CREATE TABLE batches (
        id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        first_seq INTEGER NOT NULL, last_seq INTEGER NOT NULL, message_ids TEXT NOT NULL,
        token_count INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
      `CREATE TABLE summaries (
        id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
        batch_id TEXT, level INTEGER NOT NULL DEFAULT 1, parent_summary_ids TEXT,
        original_message_ids TEXT NOT NULL, content TEXT NOT NULL, token_count INTEGER NOT NULL,
        verified INTEGER NOT NULL DEFAULT 0, verification_notes TEXT, superseded_by TEXT,
        model_ref TEXT, created_at INTEGER NOT NULL)`,
      `CREATE INDEX idx_summaries_chat ON summaries(chat_id, level)`,
      `CREATE TABLE memory_records (
        id TEXT PRIMARY KEY, scope TEXT NOT NULL, chat_id TEXT, kind TEXT NOT NULL,
        content TEXT NOT NULL, source_message_ids TEXT, pinned INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
      `CREATE TABLE models (
        id TEXT PRIMARY KEY, category TEXT NOT NULL, name TEXT NOT NULL, path TEXT NOT NULL,
        format TEXT NOT NULL, size_bytes INTEGER NOT NULL DEFAULT 0, sha256 TEXT,
        info_json TEXT NOT NULL DEFAULT '{}', compatibility_json TEXT NOT NULL DEFAULT '{}',
        config_json TEXT NOT NULL DEFAULT '{}', license TEXT, source_url TEXT,
        benchmark_json TEXT, created_at INTEGER NOT NULL)`,
      `CREATE TABLE providers (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, category TEXT NOT NULL, name TEXT NOT NULL,
        base_url TEXT, enabled INTEGER NOT NULL DEFAULT 1, paid INTEGER NOT NULL DEFAULT 1,
        default_model TEXT, active_key_id TEXT, status TEXT NOT NULL DEFAULT 'untested',
        status_message TEXT, last_tested_at INTEGER, config_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL)`,
      `CREATE TABLE provider_keys (
        id TEXT PRIMARY KEY, provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
        label TEXT NOT NULL, hint TEXT NOT NULL, created_at INTEGER NOT NULL)`,
      `CREATE TABLE provider_models (
        provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE, model_id TEXT NOT NULL,
        display_name TEXT NOT NULL, capabilities TEXT NOT NULL, context_length INTEGER,
        max_output INTEGER, info_json TEXT NOT NULL DEFAULT '{}', fetched_at INTEGER NOT NULL,
        PRIMARY KEY(provider_id, model_id))`,
      `CREATE TABLE generation_tasks (
        id TEXT PRIMARY KEY, category TEXT NOT NULL, model_ref TEXT NOT NULL, status TEXT NOT NULL,
        progress REAL NOT NULL DEFAULT 0, message TEXT NOT NULL DEFAULT '', params_json TEXT NOT NULL,
        remote_job_id TEXT, result_asset_ids TEXT NOT NULL DEFAULT '[]', chat_id TEXT, error TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
      `CREATE TABLE assets (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, path TEXT NOT NULL, mime TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0, chat_id TEXT, message_id TEXT, task_id TEXT,
        parent_asset_id TEXT, version INTEGER NOT NULL DEFAULT 1, metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL)`,
      `CREATE INDEX idx_assets_kind ON assets(kind, created_at DESC)`,
      `CREATE TABLE file_operations (
        id TEXT PRIMARY KEY, folder_id TEXT NOT NULL, op TEXT NOT NULL, source_path TEXT,
        dest_path TEXT, metadata_json TEXT NOT NULL DEFAULT '{}', origin TEXT NOT NULL,
        chat_id TEXT, undone INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`,
      `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
      `CREATE TABLE downloads (
        id TEXT PRIMARY KEY, category TEXT NOT NULL, name TEXT NOT NULL, url TEXT NOT NULL,
        dest_path TEXT NOT NULL, sha256 TEXT, total_bytes INTEGER, received_bytes INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL, error TEXT, license TEXT, meta_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
      `CREATE TABLE skills (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, body TEXT NOT NULL,
        source TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, activation TEXT NOT NULL DEFAULT 'auto',
        builtin INTEGER NOT NULL DEFAULT 0, meta_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
      `CREATE TABLE skill_files (
        skill_id TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE, path TEXT NOT NULL,
        content TEXT NOT NULL, PRIMARY KEY(skill_id, path))`,
      `CREATE TABLE plugins (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
        manifest_json TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, key_id TEXT,
        status TEXT NOT NULL DEFAULT 'untested', status_message TEXT, builtin INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
      `CREATE TABLE plugin_tools (
        plugin_id TEXT NOT NULL REFERENCES plugins(id) ON DELETE CASCADE, name TEXT NOT NULL,
        description TEXT NOT NULL, schema_json TEXT NOT NULL, tier TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY(plugin_id, name))`,
      `CREATE TABLE tool_audit (
        id TEXT PRIMARY KEY, chat_id TEXT, tool TEXT NOT NULL, args_json TEXT NOT NULL, tier TEXT NOT NULL,
        decision TEXT NOT NULL, ok INTEGER, summary TEXT, created_at INTEGER NOT NULL)`,
    ],
  },
  {
    version: 2,
    name: 'generation model files',
    sql: [
      // Single .gguf / .safetensors files. A model (row in "models") is a set of them; one file can serve several sets.
      `CREATE TABLE model_files (
        id TEXT PRIMARY KEY, path TEXT NOT NULL, name TEXT NOT NULL, size_bytes INTEGER NOT NULL, sha256 TEXT,
        role TEXT NOT NULL, kind TEXT NOT NULL, info_json TEXT NOT NULL DEFAULT '{}', license TEXT, source_url TEXT, created_at INTEGER NOT NULL)`,
      `CREATE TABLE model_components (
        model_id TEXT NOT NULL REFERENCES models(id) ON DELETE CASCADE, role TEXT NOT NULL,
        file_id TEXT NOT NULL REFERENCES model_files(id) ON DELETE CASCADE, PRIMARY KEY(model_id, role))`,
    ],
  },
];
