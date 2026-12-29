/**
 * v2 database schema. A fresh instance applies MIGRATIONS in order and records them in
 * v2_migrations. Never edit a shipped migration; append a new one.
 *
 * Tables kept from v1 (sessions, messages, machines, users, employees, reports, report_*,
 * push_*) are created by the retained v1 stores and are NOT redefined here. v2 tables do not
 * declare foreign keys to v1 tables (decision AD-07), so v2 contexts stay testable alone.
 */

export interface Migration {
    id: number
    name: string
    sql: string
}

const LINES_SQL = `
CREATE TABLE IF NOT EXISTS work_lines (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL DEFAULT 'default',
    kind TEXT NOT NULL CHECK (kind IN ('main','key','session','clone','task','subtask','review','chat','ask','tell','run','run_light')),
    parent_id TEXT REFERENCES work_lines(id) ON DELETE RESTRICT,
    root_id TEXT NOT NULL,
    depth INTEGER NOT NULL DEFAULT 0 CHECK (depth >= 0 AND depth <= 3),
    upstream TEXT NOT NULL DEFAULT 'line' CHECK (upstream IN ('line','user','schedule','system')),
    current_session_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('opening','running','blocked','delivered','closed','failed')),
    status_version INTEGER NOT NULL DEFAULT 0,
    expected_delivery TEXT NOT NULL DEFAULT 'none' CHECK (expected_delivery IN ('none','result','report','answer')),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    closed_at INTEGER,
    CHECK (current_session_id IS NULL OR kind IN ('main','key','session','clone','task','subtask','review','run'))
);
CREATE INDEX IF NOT EXISTS idx_work_lines_parent ON work_lines(parent_id, status);
CREATE INDEX IF NOT EXISTS idx_work_lines_root ON work_lines(root_id, status);
CREATE INDEX IF NOT EXISTS idx_work_lines_tick ON work_lines(status, updated_at) WHERE status IN ('opening','running','blocked','delivered');
CREATE UNIQUE INDEX IF NOT EXISTS uq_work_lines_home ON work_lines(current_session_id)
    WHERE current_session_id IS NOT NULL AND status IN ('opening','running','blocked','delivered');

CREATE TABLE IF NOT EXISTS line_specs (
    line_id TEXT PRIMARY KEY REFERENCES work_lines(id) ON DELETE CASCADE,
    namespace TEXT NOT NULL,
    employee_id TEXT,
    assignee_line_id TEXT REFERENCES work_lines(id) ON DELETE RESTRICT,
    linked_ask_line_id TEXT REFERENCES work_lines(id) ON DELETE SET NULL,
    successor_line_id TEXT REFERENCES work_lines(id) ON DELETE SET NULL,
    title TEXT, brief TEXT, goal TEXT, acceptance TEXT,
    lifetime TEXT NOT NULL DEFAULT 'once' CHECK (lifetime IN ('once','resident')),
    placement TEXT NOT NULL DEFAULT '{}',
    coordinates TEXT NOT NULL DEFAULT '{}',
    deadline_at INTEGER, timeout_notified_at INTEGER,
    revive_lease_until INTEGER,
    final_delivery_id TEXT,
    group_id TEXT,
    legacy_ref TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_line_specs_legacy ON line_specs(legacy_ref) WHERE legacy_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_line_specs_employee ON line_specs(employee_id);
CREATE INDEX IF NOT EXISTS idx_line_specs_assignee ON line_specs(assignee_line_id) WHERE assignee_line_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_line_specs_deadline ON line_specs(deadline_at) WHERE deadline_at IS NOT NULL AND timeout_notified_at IS NULL;

CREATE TABLE IF NOT EXISTS line_slots (
    namespace TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    slot_key TEXT NOT NULL CHECK (slot_key = 'main' OR (substr(slot_key, 1, 4) = 'key:' AND length(slot_key) > 4)),
    line_id TEXT NOT NULL UNIQUE REFERENCES work_lines(id) ON DELETE CASCADE,
    claimed_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, employee_id, slot_key)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS line_members (
    id TEXT PRIMARY KEY,
    line_id TEXT NOT NULL REFERENCES work_lines(id) ON DELETE CASCADE,
    member_line_id TEXT NOT NULL REFERENCES work_lines(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('lead','worker','reviewer','observer','listener','member')),
    joined_at INTEGER NOT NULL, left_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_line_members_active ON line_members(line_id, member_line_id) WHERE left_at IS NULL;

CREATE TABLE IF NOT EXISTS line_bindings (
    id TEXT PRIMARY KEY,
    line_id TEXT NOT NULL REFERENCES work_lines(id) ON DELETE CASCADE,
    session_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    reason TEXT NOT NULL CHECK (reason IN ('open','account','compact','resume','wake','retry','close')),
    bound_at INTEGER NOT NULL, unbound_at INTEGER,
    CHECK (unbound_at IS NULL OR unbound_at >= bound_at),
    UNIQUE (line_id, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_line_bindings_active ON line_bindings(line_id) WHERE unbound_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_line_bindings_session ON line_bindings(session_id, unbound_at);

CREATE TABLE IF NOT EXISTS line_pause_holds (
    id TEXT PRIMARY KEY,
    line_id TEXT NOT NULL REFERENCES work_lines(id) ON DELETE CASCADE,
    reason TEXT NOT NULL, by_actor TEXT NOT NULL, force INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL, until_at INTEGER, released_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_holds_active ON line_pause_holds(line_id) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_holds_until ON line_pause_holds(until_at) WHERE released_at IS NULL AND until_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS line_commands (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('line_open','post','deliver','update','pause','resume')),
    request_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    result_json TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE (namespace, actor_id, operation, request_id)
);

CREATE TABLE IF NOT EXISTS spawn_operations (
    id TEXT PRIMARY KEY,
    line_id TEXT NOT NULL REFERENCES work_lines(id) ON DELETE CASCADE,
    attempt INTEGER NOT NULL,
    machine_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('requested','started','bound','failed','abandoned','stopped')),
    session_id TEXT,
    lease_until INTEGER NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, error TEXT,
    UNIQUE (line_id, attempt)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_spawn_active ON spawn_operations(line_id) WHERE status IN ('requested','started');

CREATE TABLE IF NOT EXISTS line_rounds (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    destination_line_id TEXT NOT NULL REFERENCES work_lines(id) ON DELETE RESTRICT,
    session_id TEXT NOT NULL,
    binding_version INTEGER NOT NULL,
    scope TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('claimed','sent','running','completed','failed','aborted','uncertain','resolved')),
    attempts INTEGER NOT NULL DEFAULT 0,
    last_attempt_id TEXT,
    lease_until INTEGER,
    outcome TEXT CHECK (outcome IS NULL OR outcome IN ('success','failed','aborted')),
    turn_message_id TEXT,
    created_at INTEGER NOT NULL, sent_at INTEGER, acked_at INTEGER, finished_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_rounds_active_session ON line_rounds(session_id) WHERE status IN ('claimed','sent','running');
CREATE UNIQUE INDEX IF NOT EXISTS uq_rounds_active_dest ON line_rounds(destination_line_id) WHERE status IN ('claimed','sent','running');
CREATE INDEX IF NOT EXISTS idx_rounds_open ON line_rounds(status, lease_until) WHERE status IN ('claimed','sent','running','uncertain');

CREATE TABLE IF NOT EXISTS line_queue (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    command_id TEXT NOT NULL REFERENCES line_commands(id) ON DELETE RESTRICT,
    work_line_id TEXT NOT NULL REFERENCES work_lines(id) ON DELETE RESTRICT,
    destination_line_id TEXT NOT NULL REFERENCES work_lines(id) ON DELETE RESTRICT,
    control_line_id TEXT NOT NULL REFERENCES work_lines(id) ON DELETE RESTRICT,
    sender_line_id TEXT REFERENCES work_lines(id) ON DELETE RESTRICT,
    scope TEXT NOT NULL,
    reply_target TEXT,
    thread TEXT,
    kind TEXT NOT NULL CHECK (kind IN ('message','ask','tell','result','deliver','trigger','notice')),
    text TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','enqueued','running','completed','failed','uncertain','returned','canceled')),
    round_id TEXT REFERENCES line_rounds(id) ON DELETE RESTRICT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, completed_at INTEGER, error TEXT,
    UNIQUE (command_id, destination_line_id)
);
CREATE INDEX IF NOT EXISTS idx_line_queue_claim ON line_queue(destination_line_id, status, scope, created_at);
CREATE INDEX IF NOT EXISTS idx_line_queue_round ON line_queue(round_id) WHERE round_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_line_queue_control ON line_queue(control_line_id, status);
CREATE INDEX IF NOT EXISTS idx_line_queue_thread ON line_queue(thread, status) WHERE thread IS NOT NULL;

CREATE TABLE IF NOT EXISTS deliveries (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    command_id TEXT REFERENCES line_commands(id),
    line_id TEXT NOT NULL REFERENCES work_lines(id) ON DELETE RESTRICT,
    to_line_id TEXT REFERENCES work_lines(id) ON DELETE RESTRICT,
    kind TEXT NOT NULL CHECK (kind IN ('result','report','answer','draft','plan','review','integrated')),
    status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','failed','partial')),
    verdict TEXT CHECK (verdict IN ('pass','rework')),
    text TEXT NOT NULL,
    report_id TEXT,
    links TEXT NOT NULL DEFAULT '[]',
    memories TEXT NOT NULL DEFAULT '[]',
    from_session_id TEXT,
    from_binding_version INTEGER,
    source_ref TEXT,
    queue_id TEXT,
    late INTEGER NOT NULL DEFAULT 0,
    acceptance TEXT NOT NULL DEFAULT 'pending' CHECK (acceptance IN ('pending','accepted','rejected','n/a')),
    created_at INTEGER NOT NULL, decided_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_deliveries_source ON deliveries(source_ref) WHERE source_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_deliveries_line ON deliveries(line_id, created_at);
CREATE INDEX IF NOT EXISTS idx_deliveries_to ON deliveries(to_line_id, acceptance);

-- Transactional outbox: side effects (RPC to runner/CLI, push) are written in the same
-- transaction as the state change and dispatched after commit. Dispatch is idempotent on id.
CREATE TABLE IF NOT EXISTS outbox (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    topic TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','failed','dead')),
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL, done_at INTEGER, error TEXT
);
CREATE INDEX IF NOT EXISTS idx_outbox_due ON outbox(status, next_at) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS schedules (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    name TEXT NOT NULL,
    cron TEXT NOT NULL,
    timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    enabled INTEGER NOT NULL DEFAULT 0,
    mode TEXT NOT NULL CHECK (mode IN ('isolated','main')),
    owner_line_id TEXT REFERENCES work_lines(id) ON DELETE SET NULL,
    target_line_id TEXT REFERENCES work_lines(id) ON DELETE SET NULL,
    employee_id TEXT,
    prompt TEXT NOT NULL,
    placement TEXT NOT NULL DEFAULT '{}',
    max_minutes INTEGER,
    next_run_at INTEGER,
    legacy_ref TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS schedule_runs (
    id TEXT PRIMARY KEY,
    schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
    slot_at INTEGER NOT NULL,
    line_id TEXT REFERENCES work_lines(id) ON DELETE SET NULL,
    status TEXT NOT NULL CHECK (status IN ('claimed','prepared','started','done','failed','skipped')),
    note TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    UNIQUE (schedule_id, slot_at)
);
`

const EVENTS_SQL = `
CREATE TABLE IF NOT EXISTS line_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    namespace TEXT NOT NULL,
    type TEXT NOT NULL,
    line_id TEXT,
    actor TEXT NOT NULL,
    at INTEGER NOT NULL,
    data TEXT NOT NULL DEFAULT '{}' CHECK (length(CAST(data AS BLOB)) <= 512),
    dedupe_key TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_line_events_dedupe ON line_events(dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_line_events_line ON line_events(line_id, id);
CREATE INDEX IF NOT EXISTS idx_line_events_type ON line_events(type, at);

CREATE TABLE IF NOT EXISTS line_event_daily (
    namespace TEXT NOT NULL,
    day TEXT NOT NULL,
    line_id TEXT NOT NULL,
    counts TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (namespace, day, line_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS event_cursors (
    consumer TEXT PRIMARY KEY,
    cursor INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS event_archives (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id INTEGER NOT NULL, to_id INTEGER NOT NULL,
    path TEXT NOT NULL, sha256 TEXT NOT NULL, rows INTEGER NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS monitor_rules (
    key TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('guard','patrol','watch')),
    trigger TEXT NOT NULL CHECK (trigger IN ('event','clock')),
    on_events TEXT,
    every_ms INTEGER,
    predicate TEXT NOT NULL,
    params TEXT NOT NULL DEFAULT '{}',
    action TEXT NOT NULL CHECK (action IN ('remind','heal','pause','alert','escalate')),
    heal TEXT,
    outlet TEXT NOT NULL CHECK (outlet IN ('inbox','ops','daily')),
    cooldown_ms INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    description TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    CHECK ((trigger = 'event' AND on_events IS NOT NULL) OR (trigger = 'clock' AND every_ms IS NOT NULL)),
    CHECK (action <> 'heal' OR heal IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS monitor_rule_daily (
    namespace TEXT NOT NULL, day TEXT NOT NULL,
    rule_key TEXT NOT NULL REFERENCES monitor_rules(key),
    hits INTEGER NOT NULL DEFAULT 0, heals INTEGER NOT NULL DEFAULT 0, heal_failed INTEGER NOT NULL DEFAULT 0,
    alerts INTEGER NOT NULL DEFAULT 0, escalations INTEGER NOT NULL DEFAULT 0, last_hit_at INTEGER,
    PRIMARY KEY (namespace, day, rule_key)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS monitor_heal_counts (
    namespace TEXT NOT NULL, day TEXT NOT NULL, rule_key TEXT NOT NULL, target TEXT NOT NULL,
    heals INTEGER NOT NULL DEFAULT 0, escalated_at INTEGER,
    PRIMARY KEY (namespace, day, rule_key, target)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS monitor_cooldowns (
    rule_key TEXT NOT NULL, target TEXT NOT NULL, until_at INTEGER NOT NULL,
    PRIMARY KEY (rule_key, target)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS inbox_items (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('decision','delivery','violation','fault','digest')),
    title TEXT NOT NULL,
    line_id TEXT,
    employee_id TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','seen','done','dismissed')),
    payload TEXT NOT NULL DEFAULT '{}',
    dedupe_key TEXT,
    count INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_inbox_open_dedupe ON inbox_items(namespace, dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('open','seen');
CREATE INDEX IF NOT EXISTS idx_inbox_status ON inbox_items(namespace, status, updated_at);

CREATE TABLE IF NOT EXISTS issues (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    employee_id TEXT,
    text TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','expired')),
    source TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, closed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_issues_open ON issues(namespace, employee_id, status);
`

const MEMORY_SQL = `
CREATE TABLE IF NOT EXISTS address_layers (
    key TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    parent TEXT,
    instance_source TEXT NOT NULL,
    inject_limit INTEGER NOT NULL,
    max_instances_per_line INTEGER NOT NULL DEFAULT 1,
    carried_by TEXT NOT NULL DEFAULT '[]',
    lift_rule TEXT,
    readers TEXT NOT NULL DEFAULT 'default',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','trial','retired')),
    sort INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS facets (
    key TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('single','multi')),
    required INTEGER NOT NULL DEFAULT 0,
    system INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','trial','retired')),
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS facet_values (
    facet_key TEXT NOT NULL REFERENCES facets(key) ON DELETE CASCADE,
    value TEXT NOT NULL,
    covers TEXT NOT NULL,
    example TEXT, counter_example TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','trial','retired')),
    sort INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (facet_key, value)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS domains (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    name TEXT NOT NULL,
    scope TEXT,
    summary TEXT,
    summary_index TEXT,
    aliases TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','trial','merged','retired')),
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    UNIQUE (namespace, name)
);

CREATE TABLE IF NOT EXISTS memory_entries (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    chain_id TEXT NOT NULL,
    text TEXT NOT NULL,
    coordinates TEXT NOT NULL DEFAULT '{}',
    facets TEXT NOT NULL DEFAULT '{}',
    maturity TEXT NOT NULL CHECK (maturity IN ('fact','experience','principle')),
    origin TEXT NOT NULL CHECK (origin IN ('user_said','user_edit','material','decision','agent')),
    source_refs TEXT NOT NULL DEFAULT '[]',
    version INTEGER NOT NULL DEFAULT 1,
    valid_from INTEGER NOT NULL,
    valid_to INTEGER,
    status TEXT NOT NULL CHECK (status IN ('candidate','active','superseded','archived')),
    tier TEXT NOT NULL DEFAULT 'on_demand' CHECK (tier IN ('resident','on_demand')),
    pinned INTEGER NOT NULL DEFAULT 0,
    support INTEGER NOT NULL DEFAULT 1,
    recall_count INTEGER NOT NULL DEFAULT 0,
    used_count INTEGER NOT NULL DEFAULT 0,
    embedding BLOB,
    legacy_ref TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    UNIQUE (chain_id, version)
);
CREATE INDEX IF NOT EXISTS idx_memory_status ON memory_entries(namespace, status, tier);
CREATE UNIQUE INDEX IF NOT EXISTS uq_memory_legacy ON memory_entries(legacy_ref) WHERE legacy_ref IS NOT NULL;

-- One row per coordinate or facet tag. Coordinates filter, facets sort.
-- Named memory_entry_tags because v1 Store owns a table called memory_tags (AD-18).
CREATE TABLE IF NOT EXISTS memory_entry_tags (
    memory_id TEXT NOT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('coord','facet')),
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 1,
    PRIMARY KEY (memory_id, kind, key, value)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_memory_entry_tags_lookup ON memory_entry_tags(kind, key, value);

CREATE TABLE IF NOT EXISTS memory_edges (
    from_id TEXT NOT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
    to_ref TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('supersedes','source','conflicts','distilled_from')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (from_id, to_ref, kind)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS memory_recalls (
    id TEXT PRIMARY KEY,
    memory_id TEXT NOT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
    line_id TEXT,
    mode TEXT NOT NULL CHECK (mode IN ('inject','search','hook')),
    query TEXT,
    rank INTEGER NOT NULL DEFAULT 0,
    used INTEGER,
    missed INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_recalls_line ON memory_recalls(line_id, created_at);
CREATE INDEX IF NOT EXISTS idx_memory_recalls_memory ON memory_recalls(memory_id, created_at);

CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(text, content='memory_entries', content_rowid='rowid', tokenize='unicode61');

CREATE TABLE IF NOT EXISTS memory_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job TEXT NOT NULL,
    day TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running','done','failed')),
    stats TEXT NOT NULL DEFAULT '{}',
    started_at INTEGER NOT NULL, finished_at INTEGER,
    UNIQUE (job, day)
);
`

const SEED_SQL = `
INSERT OR IGNORE INTO address_layers (key, label, parent, instance_source, inject_limit, max_instances_per_line, carried_by, lift_rule, readers, status, sort, created_at) VALUES
 ('user', '你', NULL, 'accounts', 15, 1, '["*"]', NULL, 'default', 'active', 0, 0),
 ('employee', '员工', 'user', 'employees', 20, 1, '["main","key","clone","task","subtask","review","run","run_light","ask"]', NULL, 'default', 'active', 1, 0),
 ('domain', '领域', 'user', 'domains', 10, 2, '["*"]', NULL, 'default', 'active', 2, 0),
 ('item', '事项', 'domain', 'lines', 8, 1, '["task","subtask","review","clone"]', 'item_to_domain', 'default', 'active', 3, 0);

INSERT OR IGNORE INTO facets (key, label, mode, required, system, status, created_at) VALUES
 ('maturity', '成熟度', 'single', 1, 1, 'active', 0),
 ('topic', '主题', 'multi', 0, 0, 'active', 0);

INSERT OR IGNORE INTO facet_values (facet_key, value, covers, example, status, sort, created_at) VALUES
 ('maturity', 'fact', '一条事实：某物在哪、是什么、多少', '员工的文件放在哪台机器上', 'active', 0, 0),
 ('maturity', 'experience', '做事的经验：怎么做更好，可被推翻', '改价前先在测试环境核一遍', 'active', 1, 0),
 ('maturity', 'principle', '必须遵守的规则：用户定的或反复验证的', '不自动推送', 'active', 2, 0),
 ('topic', '审美', '视觉、配色、排版、风格上的好坏判断', '圣诞主题用暖红配深绿', 'active', 0, 0),
 ('topic', '交付与汇报', '怎么交付、怎么写报告、怎么汇报', '结论先行', 'active', 1, 0),
 ('topic', '工程与部署', '代码、构建、部署、发布', '部署后要重启 runner', 'active', 2, 0),
 ('topic', '测试与验证', '怎么测、怎么验收', '界面改动截真实页面确认', 'active', 3, 0),
 ('topic', '积分与成本', '积分、额度、钱包、花费上限', '单次花费不超过 100 元', 'active', 4, 0),
 ('topic', '权限与安全', '谁能做什么、令牌、生产操作', '令牌返回 401 就停下', 'active', 5, 0),
 ('topic', '内容与增长', '内容创作、选题、增长', '标题不用感叹号', 'active', 6, 0),
 ('topic', '工具与环境', '本机环境、工具用法', '打印配置前先过滤密钥', 'active', 7, 0),
 ('topic', '其他', '以上都不是', NULL, 'active', 8, 0);
`

const MIGRATION_5_SQL = `
-- memory_edges: add kind 'related' (user-made undirected link). Rebuild because of the CHECK.
CREATE TABLE memory_edges_new (
    from_id TEXT NOT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
    to_ref TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('supersedes','source','conflicts','distilled_from','related')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (from_id, to_ref, kind)
) WITHOUT ROWID;
INSERT INTO memory_edges_new SELECT from_id, to_ref, kind, created_at FROM memory_edges;
DROP TABLE memory_edges;
ALTER TABLE memory_edges_new RENAME TO memory_edges;

-- Raw-material layer: decisions (not memories).
CREATE TABLE IF NOT EXISTS decision_records (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    question TEXT NOT NULL,
    options TEXT NOT NULL DEFAULT '[]',
    choice TEXT NOT NULL,
    decided_by TEXT NOT NULL CHECK (decided_by IN ('user','employee','rule')),
    coordinates TEXT NOT NULL DEFAULT '{}',
    source_ref TEXT,
    legacy_ref TEXT,
    created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_decision_records_legacy ON decision_records(legacy_ref) WHERE legacy_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_decision_records_time ON decision_records(namespace, created_at);
`

const MIGRATION_6_SQL = `
-- memory_extras
-- 1. FTS with trigram: unicode61 treats a run of Han characters as one token.
DROP TABLE IF EXISTS memory_fts;
CREATE VIRTUAL TABLE memory_fts USING fts5(text, content='memory_entries', content_rowid='rowid', tokenize='trigram');
INSERT INTO memory_fts(memory_fts) VALUES ('rebuild');
-- 2. facet question + fallback value for the judge
ALTER TABLE facets ADD COLUMN question TEXT;
ALTER TABLE facets ADD COLUMN fallback TEXT;
UPDATE facets SET question = '这条记忆是事实、经验，还是必须遵守的原则？', fallback = 'experience' WHERE key = 'maturity';
UPDATE facets SET question = '这条记忆主要讲的是哪个主题？', fallback = '其他' WHERE key = 'topic';
-- 3. facet value extras
ALTER TABLE facet_values ADD COLUMN label TEXT;
ALTER TABLE facet_values ADD COLUMN extra_schema TEXT;
ALTER TABLE facet_values ADD COLUMN recall_policy TEXT NOT NULL DEFAULT 'on_demand';
ALTER TABLE facet_values ADD COLUMN hits INTEGER NOT NULL DEFAULT 0;
UPDATE facet_values SET label = '事实' WHERE facet_key = 'maturity' AND value = 'fact';
UPDATE facet_values SET label = '经验' WHERE facet_key = 'maturity' AND value = 'experience';
UPDATE facet_values SET label = '原则' WHERE facet_key = 'maturity' AND value = 'principle';
UPDATE facet_values SET label = value WHERE facet_key = 'topic';
-- 4. entry recency
ALTER TABLE memory_entries ADD COLUMN last_seen_at INTEGER;
ALTER TABLE memory_entries ADD COLUMN last_used_at INTEGER;
-- 5. audit + undo (morning report items undo through this table)
CREATE TABLE IF NOT EXISTS memory_changes (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    memory_id TEXT,
    action TEXT NOT NULL,
    actor TEXT NOT NULL,
    detail TEXT,
    undo TEXT,
    undone_at INTEGER,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_changes_time ON memory_changes(namespace, created_at);
CREATE INDEX IF NOT EXISTS idx_memory_changes_memory ON memory_changes(memory_id, created_at);
-- 6. paid API spend ledger (judge, embeddings)
CREATE TABLE IF NOT EXISTS memory_spend (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    kind TEXT NOT NULL,
    cost_usd REAL NOT NULL,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_spend_time ON memory_spend(namespace, created_at);
`

// Repair for databases that recorded migration 3 before AD-18 renamed the tag table
// (migration 3 was edited in place once; never again — append instead).
const MIGRATION_7_SQL = `
CREATE TABLE IF NOT EXISTS memory_entry_tags (
    memory_id TEXT NOT NULL REFERENCES memory_entries(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('coord','facet')),
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 1,
    PRIMARY KEY (memory_id, kind, key, value)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_memory_entry_tags_lookup ON memory_entry_tags(kind, key, value);
`

/** Migration 8 (AD-35): employee positions. No row = staff. At most one supervisor and one overseer per namespace. */
const MIGRATION_8_SQL = `
CREATE TABLE IF NOT EXISTS employee_roles (
    namespace TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    position TEXT NOT NULL CHECK (position IN ('staff','supervisor','overseer')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, employee_id)
) WITHOUT ROWID;
CREATE UNIQUE INDEX IF NOT EXISTS idx_employee_roles_single ON employee_roles(namespace, position) WHERE position IN ('supervisor','overseer');
`

/** Migration 9: a report's line is looked up through deliveries.report_id (reportList, ReportSummary.lineId). */
const MIGRATION_9_SQL = `
CREATE INDEX IF NOT EXISTS idx_deliveries_report ON deliveries(report_id) WHERE report_id IS NOT NULL;
`

/** Migration 10: a domain's display name (e.g. a Chinese name for an id like market-room). Null = show the id. Labels are instance data, seeded outside the repo. */
const MIGRATION_10_SQL = `
ALTER TABLE domains ADD COLUMN label TEXT;
`

/**
 * Migration 11: an outbox row is claimed before it runs. status gains 'leased' with
 * lease_until, so the post-commit dispatch and the tick never run the same row twice. SQLite cannot change a
 * CHECK, so the table is rebuilt and the rows copied.
 */
const MIGRATION_11_SQL = `
CREATE TABLE outbox_new (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    topic TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','leased','done','failed','dead')),
    attempts INTEGER NOT NULL DEFAULT 0,
    next_at INTEGER NOT NULL,
    lease_until INTEGER,
    created_at INTEGER NOT NULL, done_at INTEGER, error TEXT
);
INSERT INTO outbox_new (id, namespace, topic, payload, status, attempts, next_at, created_at, done_at, error)
    SELECT id, namespace, topic, payload, status, attempts, next_at, created_at, done_at, error FROM outbox;
DROP TABLE outbox;
ALTER TABLE outbox_new RENAME TO outbox;
CREATE INDEX IF NOT EXISTS idx_outbox_due ON outbox(status, next_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_outbox_lease ON outbox(lease_until) WHERE status = 'leased';
`

/**
 * Migration 12 (desk): the user's answers to ```decide questions in delivered reports. An inbox question keeps
 * its answer in inbox_items; a report question has no row of its own. question_key = hash of the question text,
 * so an edited report asks again only what changed. withdrawn_at set = the question is open again.
 */
const MIGRATION_12_SQL = `
CREATE TABLE IF NOT EXISTS report_ask_answers (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    report_id TEXT NOT NULL,
    n INTEGER NOT NULL,
    question_key TEXT NOT NULL,
    question TEXT NOT NULL,
    choice TEXT,
    note TEXT,
    line_id TEXT,
    sent_to_line_id TEXT,
    queue_id TEXT,
    answered_at INTEGER NOT NULL,
    withdrawn_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_report_ask_answers_open ON report_ask_answers(namespace, report_id, question_key) WHERE withdrawn_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_report_ask_answers_unsent ON report_ask_answers(answered_at) WHERE queue_id IS NULL AND withdrawn_at IS NULL;
`

/**
 * Migration 13 (desk): the check before ask_user.
 *   held_asks     questions that did not go to the user (mode held), or would not have (mode shadow).
 *   ask_gate_log  one row per checked question, for the share of held and forced ones.
 */
const MIGRATION_13_SQL = `
CREATE TABLE IF NOT EXISTS held_asks (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('held','shadow')),
    reason TEXT NOT NULL CHECK (reason IN ('found','ruled','undoable')),
    question TEXT NOT NULL,
    how TEXT NOT NULL,
    reply TEXT NOT NULL,
    ref TEXT,
    probability REAL,
    employee_id TEXT,
    line_id TEXT,
    dedupe_key TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_held_asks_dedupe ON held_asks(namespace, dedupe_key);
CREATE INDEX IF NOT EXISTS idx_held_asks_time ON held_asks(namespace, mode, created_at);
CREATE TABLE IF NOT EXISTS ask_gate_log (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('asked','held')),
    cause TEXT NOT NULL CHECK (cause IN ('lock','force','unsure','judge_failed','shadow','found','ruled','undoable')),
    force_reason TEXT,
    employee_id TEXT,
    line_id TEXT,
    held_id TEXT,
    judge_ms INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ask_gate_log_time ON ask_gate_log(namespace, created_at);
`

/**
 * Migration 14: one message turned into work (composePlan, composeRun). compose_plans keeps the sentences,
 * plan_parts what the system suggested and what the user chose (the samples it learns from, and the hit
 * rate), compose_runs the stored result per request id. Written only by hub/src/v2/plan.
 */
const MIGRATION_14_SQL = `
CREATE TABLE IF NOT EXISTS compose_plans (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    segments TEXT NOT NULL,
    judged INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_compose_plans_age ON compose_plans(namespace, created_at);
CREATE TABLE IF NOT EXISTS plan_parts (
    id TEXT PRIMARY KEY,
    plan_id TEXT NOT NULL REFERENCES compose_plans(id) ON DELETE CASCADE,
    namespace TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('do','rule','question','ack')),
    words TEXT NOT NULL,
    basis TEXT,
    suggested_employee_id TEXT,
    suggested_line_id TEXT,
    final_employee_id TEXT,
    final_line_id TEXT,
    run_at INTEGER,
    created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plan_parts_plan ON plan_parts(plan_id);
CREATE INDEX IF NOT EXISTS idx_plan_parts_run ON plan_parts(namespace, run_at) WHERE run_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS compose_runs (
    namespace TEXT NOT NULL,
    request_id TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, request_id)
) WITHOUT ROWID;
`

/**
 * Migration 15: a lease token on every claim, so a holder whose lease ran out cannot settle
 * the next holder's lease. A separate migration because 11 may already be applied; 12–14 are
 * reserved for the desk context.
 */
const MIGRATION_15_SQL = `
ALTER TABLE outbox ADD COLUMN lease_token TEXT;
`

/** Migration 16: an employee's thinking effort. The v1 employees table has no column for it. */
const MIGRATION_16_SQL = `
CREATE TABLE IF NOT EXISTS employee_settings (
    namespace TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    think_effort TEXT CHECK (think_effort IS NULL OR think_effort IN ('low','medium','high','xhigh','max')),
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, employee_id)
) WITHOUT ROWID;
`

/** Migration 17 (desk): what the user pinned and put away on the 事项 list. The work itself is not touched. */
const MIGRATION_17_SQL = `
CREATE TABLE IF NOT EXISTS item_marks (
    namespace TEXT NOT NULL,
    line_id TEXT NOT NULL,
    pinned_at INTEGER,
    archived_at INTEGER,
    PRIMARY KEY (namespace, line_id)
) WITHOUT ROWID;
`

/** Migration 18 (desk): 挂起 of an item, off the list until then. */
const MIGRATION_18_SQL = `
ALTER TABLE item_marks ADD COLUMN snoozed_until INTEGER;
`

/** Migration 19 (lines): why a spawn was asked for. 'rebind' = account.rebind: it replaces a live session (T11), also after a hub restart. */
const MIGRATION_19_SQL = `
ALTER TABLE spawn_operations ADD COLUMN intent TEXT CHECK (intent IS NULL OR intent IN ('rebind'));
`

/** Migration 25 (lines): 1 = this start took the conversation of an earlier session up again. If it dies at once, the next start is an empty one. */
const MIGRATION_25_SQL = `
ALTER TABLE spawn_operations ADD COLUMN resumed INTEGER NOT NULL DEFAULT 0;
`

/**
 * Migration 26 (lines/sleep.ts): each time an idle session was put to sleep. mode: on | dry (only written down) | missed
 * (words came in the same moment: it stayed awake). services: what it had running, closed with it or left.
 */
const MIGRATION_26_SQL = `
CREATE TABLE IF NOT EXISTS line_sleeps (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    line_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    machine_id TEXT NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('on','dry','missed')),
    why TEXT NOT NULL CHECK (why IN ('idle','memory','many')),
    idle_ms INTEGER NOT NULL,
    freed_mb INTEGER NOT NULL,
    services TEXT NOT NULL DEFAULT '[]',
    slept_at INTEGER NOT NULL,
    woke_at INTEGER,
    wake_ms INTEGER,
    wake_how TEXT,
    told_round TEXT
);
CREATE INDEX IF NOT EXISTS idx_line_sleeps_line ON line_sleeps(line_id, slept_at);
`

/**
 * Migration 20 (task B, report_asset_delete): the audit row of a deleted report file. Same columns as v1's table
 * (store/reports.ts), so the v1 → v2 copy and the rerun guard (migrate/steps/reports.ts) read one shape.
 * IF NOT EXISTS: an instance migrated from v1 already has the table.
 */
const MIGRATION_20_SQL = `
CREATE TABLE IF NOT EXISTS report_asset_deletions (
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
CREATE INDEX IF NOT EXISTS idx_report_asset_deletions_report ON report_asset_deletions(namespace, report_id);
`

/**
 * Migration 21: memories an agent handed over with its text escaped for HTML (「git show &lt;sha&gt;」). New ones are
 * undone on the way in (memory/unescape.ts); this does the same once for those that are there. A text with `code` in it
 * is left alone, as there. &amp; goes last, so 「&amp;lt;」 becomes 「&lt;」 and no further.
 */
const MIGRATION_21_SQL = `
UPDATE memory_entries SET text = replace(replace(replace(replace(text, '&lt;', '<'), '&gt;', '>'), '&quot;', '"'), '&amp;', '&')
 WHERE origin NOT IN ('user_said','user_edit') AND (text LIKE '%&lt;%' OR text LIKE '%&gt;%') AND instr(text, char(96)) = 0;
INSERT INTO memory_fts(memory_fts) VALUES ('rebuild');
`

/** 父事项: items of one goal. No line, so none of the running rules change. An item is in one group at most. */
const MIGRATION_22_SQL = `
CREATE TABLE item_groups (
    id TEXT PRIMARY KEY,
    namespace TEXT NOT NULL,
    title TEXT NOT NULL,
    summary_line_id TEXT REFERENCES work_lines(id) ON DELETE SET NULL,
    summaries INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    closed_at INTEGER
);
CREATE INDEX idx_item_groups_open ON item_groups(namespace, closed_at);
CREATE TABLE item_group_members (
    group_id TEXT NOT NULL REFERENCES item_groups(id) ON DELETE CASCADE,
    line_id TEXT PRIMARY KEY REFERENCES work_lines(id) ON DELETE CASCADE,
    position INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_item_group_members_group ON item_group_members(group_id, position);
`

/** What went along with a part when it was handed out: ids of older items. JSON list; NULL = nothing. */
const MIGRATION_23_SQL = `ALTER TABLE plan_parts ADD COLUMN carry TEXT;`

/**
 * Migration 24 (desk): what the user did with a question other than answer it. ask_id = the id of askList.
 *   closed_at      不用定了. It is no answer, and nobody is woken for it
 *   snoozed_until  先放着: off the list until then
 *   apart_at       a question that went into the one of a newer report was taken out again
 *   told           what its employee last heard of it: 'closed' or 'open' (NULL = nothing), with round told_round
 */
const MIGRATION_24_SQL = `
CREATE TABLE ask_marks (
    namespace TEXT NOT NULL,
    ask_id TEXT NOT NULL,
    question TEXT NOT NULL,
    title TEXT NOT NULL,
    line_id TEXT,
    closed_at INTEGER,
    snoozed_until INTEGER,
    apart_at INTEGER,
    told TEXT CHECK (told IN ('closed','open')),
    told_round TEXT,
    PRIMARY KEY (namespace, ask_id)
) WITHOUT ROWID;
`

/**
 * Migration 27 (desk): an answer that an employee read in the words of the user, for a question that was open. The card stays; the option is only picked beforehand. would and why: what closing it without a press would have done, kept to
 * see how often that would have been right. What the user then chose is not here: guesses.ts reads it from where answers stand.
 *   ask_id     the id of askList · queue_id  the message · quote  its words · option_id  the option of the question
 */
const MIGRATION_27_SQL = `
CREATE TABLE ask_guesses (
    namespace TEXT NOT NULL,
    ask_id TEXT NOT NULL,
    queue_id TEXT NOT NULL,
    line_id TEXT NOT NULL,
    question TEXT NOT NULL,
    option_id TEXT NOT NULL,
    option_label TEXT NOT NULL,
    quote TEXT NOT NULL,
    said_at INTEGER NOT NULL,
    made_at INTEGER NOT NULL,
    would TEXT NOT NULL CHECK (would IN ('close','keep')),
    why TEXT,
    PRIMARY KEY (namespace, ask_id, queue_id)
) WITHOUT ROWID;
`

/** Migration 28 (plugins): what an employee has on. No row = the default of the plugin. */
const MIGRATION_28_SQL = `
CREATE TABLE IF NOT EXISTS employee_plugins (
    namespace TEXT NOT NULL,
    employee_id TEXT NOT NULL,
    plugin_id TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    level TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (namespace, employee_id, plugin_id)
) WITHOUT ROWID;
`

/** Migration 29 (desk): 知道了 on what an item handed in: read up to this time. */
const MIGRATION_29_SQL = `
ALTER TABLE item_marks ADD COLUMN seen_at INTEGER;
`

/** Migration 30 (lines): whom an item waits for, as its employee said at the end of a turn (lines/waits.ts). One per line, the newest. */
const MIGRATION_30_SQL = `
CREATE TABLE line_waits (
    line_id TEXT PRIMARY KEY REFERENCES work_lines(id) ON DELETE CASCADE,
    namespace TEXT NOT NULL,
    round_id TEXT NOT NULL,
    who TEXT NOT NULL,
    what TEXT NOT NULL,
    since INTEGER NOT NULL,
    until INTEGER NOT NULL
) WITHOUT ROWID;
`

/**
 * Migration 31 (lines): the lists of 事项 look up the newest queue row and the last finished round of every line.
 * The index on messages is in the v1 store (ensureIndexesPresent), which owns that table.
 */
const MIGRATION_31_SQL = `
CREATE INDEX IF NOT EXISTS idx_line_queue_work_updated ON line_queue(work_line_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_rounds_dest_finished ON line_rounds(destination_line_id, status, finished_at);
`

/**
 * Migration 32 (lines): does a schedule report to the user (lines/runReports.ts)? 0 for the ones that are there: their results went to
 * the employee only, and all of them reporting at once would fill the inbox. reports_by: who chose, null = nobody yet.
 */
const MIGRATION_32_SQL = `
ALTER TABLE schedules ADD COLUMN reports INTEGER NOT NULL DEFAULT 0;
ALTER TABLE schedules ADD COLUMN reports_by TEXT;
CREATE INDEX IF NOT EXISTS idx_schedule_runs_line ON schedule_runs(line_id);
`

export const MIGRATIONS: readonly Migration[] = [
    { id: 1, name: 'lines', sql: LINES_SQL },
    { id: 2, name: 'events_monitor_inbox', sql: EVENTS_SQL },
    { id: 3, name: 'memory', sql: MEMORY_SQL },
    { id: 4, name: 'seed_registries', sql: SEED_SQL },
    { id: 5, name: 'memory_related_edges_and_decisions', sql: MIGRATION_5_SQL },
    { id: 6, name: 'memory_extras', sql: MIGRATION_6_SQL },
    { id: 7, name: 'repair_memory_entry_tags', sql: MIGRATION_7_SQL },
    { id: 8, name: 'employee_roles', sql: MIGRATION_8_SQL },
    { id: 9, name: 'deliveries_report_index', sql: MIGRATION_9_SQL },
    { id: 10, name: 'domain_labels', sql: MIGRATION_10_SQL },
    { id: 11, name: 'outbox_lease', sql: MIGRATION_11_SQL },
    { id: 12, name: 'desk_report_answers', sql: MIGRATION_12_SQL },
    { id: 13, name: 'desk_ask_gate', sql: MIGRATION_13_SQL },
    { id: 14, name: 'compose_plan', sql: MIGRATION_14_SQL },
    { id: 15, name: 'outbox_lease_token', sql: MIGRATION_15_SQL },
    { id: 16, name: 'employee_settings', sql: MIGRATION_16_SQL },
    { id: 17, name: 'desk_item_marks', sql: MIGRATION_17_SQL },
    { id: 18, name: 'desk_item_snooze', sql: MIGRATION_18_SQL },
    { id: 19, name: 'spawn_intent', sql: MIGRATION_19_SQL },
    { id: 20, name: 'report_asset_deletions', sql: MIGRATION_20_SQL },
    { id: 21, name: 'memory_unescape_html', sql: MIGRATION_21_SQL },
    { id: 22, name: 'item_groups', sql: MIGRATION_22_SQL },
    { id: 23, name: 'plan_carry', sql: MIGRATION_23_SQL },
    { id: 24, name: 'desk_ask_marks', sql: MIGRATION_24_SQL },
    { id: 25, name: 'spawn_resumed', sql: MIGRATION_25_SQL },
    { id: 26, name: 'line_sleeps', sql: MIGRATION_26_SQL },
    { id: 27, name: 'desk_ask_guesses', sql: MIGRATION_27_SQL },
    { id: 28, name: 'employee_plugins', sql: MIGRATION_28_SQL },
    { id: 29, name: 'desk_item_seen', sql: MIGRATION_29_SQL },
    { id: 30, name: 'line_waits', sql: MIGRATION_30_SQL },
    { id: 31, name: 'line_lookup_indexes', sql: MIGRATION_31_SQL },
    { id: 32, name: 'schedule_reports', sql: MIGRATION_32_SQL },
]

/** Tables owned by v2. Used by tests and by the migration verifier. */
export const V2_TABLES = [
    'work_lines', 'line_specs', 'line_slots', 'line_members', 'line_bindings', 'line_pause_holds',
    'line_commands', 'spawn_operations', 'line_rounds', 'line_queue', 'deliveries', 'outbox',
    'schedules', 'schedule_runs',
    'line_events', 'line_event_daily', 'event_cursors', 'event_archives',
    'monitor_rules', 'monitor_rule_daily', 'monitor_heal_counts', 'monitor_cooldowns',
    'inbox_items', 'issues',
    'address_layers', 'facets', 'facet_values', 'domains',
    'memory_entries', 'memory_entry_tags', 'memory_edges', 'memory_recalls', 'memory_fts', 'memory_jobs', 'decision_records', 'memory_changes', 'memory_spend',
    'employee_roles',
    'employee_settings',
    'report_ask_answers', 'held_asks', 'ask_gate_log', 'item_marks', 'ask_marks', 'ask_guesses',
    'compose_plans', 'plan_parts', 'compose_runs',
    'item_groups', 'item_group_members',
    'line_sleeps', 'line_waits',
    'employee_plugins',
] as const
