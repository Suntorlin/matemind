-- v1 DDL frozen from matemind.db on 2026-12-22 for migration tests.
CREATE TABLE employee_inbox (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL DEFAULT 'default',
        employee_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        session_id TEXT,
        status TEXT NOT NULL DEFAULT 'new',
        created_at INTEGER NOT NULL,
        done_at INTEGER,
        FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );
CREATE TABLE employee_issues (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL DEFAULT 'default',
        employee_id TEXT NOT NULL,
        text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        seen_count INTEGER NOT NULL DEFAULT 1,
        escalated_at INTEGER,
        closed_at INTEGER,
        close_note TEXT,
        FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );
CREATE TABLE employee_items (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        employee_id TEXT NOT NULL,
        title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        progress TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
CREATE TABLE employee_sessions (
        session_id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL DEFAULT 'default',
        employee_id TEXT NOT NULL,
        role TEXT NOT NULL,
        title TEXT NOT NULL,
        task TEXT NOT NULL,
        spawned_by TEXT,
        key TEXT,
        result TEXT,
        result_at INTEGER,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );
CREATE TABLE employees (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL DEFAULT 'default',
        name TEXT NOT NULL,
        emoji TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        home_path TEXT NOT NULL,
        machine_id TEXT NOT NULL,
        directory TEXT NOT NULL,
        agent TEXT NOT NULL,
        model TEXT,
        permission_mode TEXT,
        account_group TEXT,
        timezone TEXT NOT NULL,
        main_session_id TEXT,
        main_session_started_at INTEGER,
        main_session_compactions INTEGER NOT NULL DEFAULT 0,
        daily_reset_hour INTEGER NOT NULL DEFAULT 4,
        compact_threshold REAL NOT NULL DEFAULT 0.75,
        webhook_slug TEXT UNIQUE,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    , last_log_at INTEGER, sort_order INTEGER, pinned INTEGER, snooze_until INTEGER);
CREATE TABLE groups (
                id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL DEFAULT 'default',
                name TEXT NOT NULL,
                description TEXT,
                note_session_id TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            , archived_at INTEGER, kind TEXT NOT NULL DEFAULT 'chat', tag TEXT, status TEXT, goal TEXT, non_goals TEXT, acceptance TEXT, repo_path TEXT, machine_id TEXT, lead_session_id TEXT, completed_at INTEGER, employee_id TEXT);
CREATE TABLE machines (
                id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL DEFAULT 'default',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                metadata TEXT,
                metadata_version INTEGER DEFAULT 1,
                runner_state TEXT,
                runner_state_version INTEGER DEFAULT 1,
                active INTEGER DEFAULT 0,
                active_at INTEGER,
                seq INTEGER DEFAULT 0
            );
CREATE TABLE memories (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL DEFAULT 'default',
        text TEXT NOT NULL,
        level TEXT NOT NULL,
        scope TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        reason TEXT,
        source TEXT NOT NULL,
        source_label TEXT,
        session_id TEXT,
        said INTEGER NOT NULL DEFAULT 0,
        support INTEGER NOT NULL DEFAULT 1,
        jev TEXT,
        overridden TEXT,
        replaces TEXT,
        version INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    , employee_id TEXT, pinned INTEGER NOT NULL DEFAULT 0);
CREATE TABLE memory_links (
        namespace TEXT NOT NULL DEFAULT 'default',
        from_id TEXT NOT NULL,
        to_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (from_id, to_id),
        FOREIGN KEY (from_id) REFERENCES memories(id) ON DELETE CASCADE,
        FOREIGN KEY (to_id) REFERENCES memories(id) ON DELETE CASCADE
    );
CREATE TABLE memory_tags (
        memory_id TEXT NOT NULL,
        namespace TEXT NOT NULL DEFAULT 'default',
        tag TEXT NOT NULL,
        PRIMARY KEY (memory_id, tag),
        FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
    );
CREATE TABLE memory_vectors (
        memory_id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL DEFAULT 'default',
        model TEXT NOT NULL,
        text_hash TEXT NOT NULL,
        vector TEXT NOT NULL,
        created_at INTEGER NOT NULL, checked TEXT,
        FOREIGN KEY (memory_id) REFERENCES memories(id) ON DELETE CASCADE
    );
CREATE TABLE report_assets (
                    id TEXT PRIMARY KEY,
                    report_id TEXT NOT NULL,
                    namespace TEXT NOT NULL DEFAULT 'default',
                    file_name TEXT NOT NULL,
                    storage_key TEXT NOT NULL,
                    mime_type TEXT NOT NULL,
                    size INTEGER NOT NULL,
                    caption TEXT,
                    created_at INTEGER NOT NULL,
                    FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE
                );
CREATE TABLE report_asset_deletions (
        id TEXT PRIMARY KEY,
        namespace TEXT NOT NULL,
        report_id TEXT NOT NULL,
        asset_id TEXT NOT NULL,
        file_name TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        reason TEXT NOT NULL,
        actor TEXT NOT NULL,
        unreferenced_since INTEGER,
        deleted_at INTEGER NOT NULL
    );
CREATE TABLE report_gallery (
                report_id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL DEFAULT 'default',
                added_at INTEGER NOT NULL,
                expires_at INTEGER,
                starred_at INTEGER,
                FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE
            );
CREATE TABLE report_pages (
                report_id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL DEFAULT 'default',
                html TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE
            );
CREATE TABLE report_shares (
                    id TEXT PRIMARY KEY,
                    report_id TEXT NOT NULL,
                    namespace TEXT NOT NULL DEFAULT 'default',
                    token TEXT NOT NULL UNIQUE,
                    created_by TEXT,
                    created_at INTEGER NOT NULL,
                    expires_at INTEGER,
                    revoked_at INTEGER,
                    FOREIGN KEY (report_id) REFERENCES reports(id) ON DELETE CASCADE
                );
CREATE TABLE reports (
                    id TEXT PRIMARY KEY,
                    namespace TEXT NOT NULL DEFAULT 'default',
                    session_id TEXT,
                    task_id TEXT,
                    title TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'unknown',
                    markdown TEXT NOT NULL DEFAULT '',
                    metadata TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL,
                    FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE SET NULL
                );
CREATE TABLE scheduled_tasks (
                id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL DEFAULT 'default',
                name TEXT NOT NULL,
                prompt TEXT NOT NULL,
                prompt_file TEXT,
                machine_id TEXT NOT NULL,
                directory TEXT NOT NULL,
                agent TEXT NOT NULL,
                model TEXT,
                think_effort TEXT,
                permission_mode TEXT,
                account_id TEXT,
                worktree INTEGER NOT NULL DEFAULT 0,
                max_minutes INTEGER NOT NULL DEFAULT 90,
                spec TEXT NOT NULL,
                timezone TEXT NOT NULL,
                enabled INTEGER NOT NULL DEFAULT 1,
                next_run_at INTEGER,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            , employee_id TEXT, session_target TEXT NOT NULL DEFAULT 'isolated');
CREATE TABLE session_tasks (
                id TEXT PRIMARY KEY,
                namespace TEXT NOT NULL DEFAULT 'default',
                tag TEXT NOT NULL,
                title TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'open',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                completed_at INTEGER
            );
CREATE TABLE sessions (
                id TEXT PRIMARY KEY,
                tag TEXT,
                namespace TEXT NOT NULL DEFAULT 'default',
                machine_id TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                metadata TEXT,
                metadata_version INTEGER DEFAULT 1,
                agent_state TEXT,
                agent_state_version INTEGER DEFAULT 1,
                todos TEXT,
                todos_updated_at INTEGER,
                active INTEGER DEFAULT 0,
                active_at INTEGER,
                seq INTEGER DEFAULT 0
            , preview_url TEXT);
CREATE INDEX idx_employee_inbox_new
        ON employee_inbox(employee_id, status, created_at);
CREATE INDEX idx_employee_issues_open
        ON employee_issues(employee_id, status, last_seen);
CREATE INDEX idx_employee_items_employee ON employee_items(namespace, employee_id, updated_at);
CREATE INDEX idx_employee_sessions_employee
        ON employee_sessions(employee_id, created_at);
CREATE INDEX idx_employees_namespace ON employees(namespace, status);
CREATE INDEX idx_groups_namespace ON groups(namespace);
CREATE INDEX idx_groups_namespace_kind ON groups(namespace, kind, tag);
CREATE INDEX idx_machines_namespace ON machines(namespace);
CREATE INDEX idx_memories_employee ON memories(namespace, employee_id);
CREATE INDEX idx_memories_namespace_status ON memories(namespace, status);
CREATE INDEX idx_memory_links_namespace ON memory_links(namespace);
CREATE INDEX idx_memory_tags_namespace_tag ON memory_tags(namespace, tag);
CREATE INDEX idx_memory_vectors_namespace ON memory_vectors(namespace);
CREATE INDEX idx_report_assets_report
                    ON report_assets(report_id, created_at ASC);
CREATE UNIQUE INDEX idx_report_assets_storage_key
                    ON report_assets(report_id, storage_key);
CREATE INDEX idx_report_gallery_namespace
                ON report_gallery(namespace, added_at DESC);
CREATE INDEX idx_report_shares_report
                    ON report_shares(report_id, created_at DESC);
CREATE INDEX idx_report_shares_token
                    ON report_shares(token);
CREATE INDEX idx_reports_namespace_updated
                    ON reports(namespace, updated_at DESC);
CREATE INDEX idx_reports_session_namespace
                    ON reports(session_id, namespace);
CREATE INDEX idx_scheduled_tasks_due
                ON scheduled_tasks(enabled, next_run_at);
CREATE INDEX idx_session_tasks_namespace
                ON session_tasks(namespace, tag, created_at);
CREATE INDEX idx_sessions_tag ON sessions(tag);
CREATE INDEX idx_sessions_tag_namespace ON sessions(tag, namespace);
CREATE TABLE employee_item_events (
        id TEXT PRIMARY KEY, item_id TEXT NOT NULL, namespace TEXT NOT NULL, session_id TEXT NOT NULL, turn_index INTEGER NOT NULL,
        user_message_id TEXT, kind TEXT NOT NULL, note TEXT NOT NULL, report_id TEXT, at INTEGER NOT NULL, UNIQUE(session_id, turn_index)
    );
CREATE TABLE group_members (
        id INTEGER PRIMARY KEY AUTOINCREMENT, group_id TEXT NOT NULL, namespace TEXT NOT NULL DEFAULT 'default', member_type TEXT NOT NULL,
        session_id TEXT, user_id INTEGER, role TEXT NOT NULL DEFAULT 'member', created_at INTEGER NOT NULL
    );
CREATE TABLE conversation_turns (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, turn_index INTEGER NOT NULL, status TEXT NOT NULL, user_message_id TEXT, user_seq INTEGER,
        agent_start_seq INTEGER, agent_end_seq INTEGER, message_count INTEGER NOT NULL DEFAULT 0, user_preview TEXT, assistant_preview TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
CREATE TABLE messages (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL, seq INTEGER NOT NULL, local_id TEXT
    );
