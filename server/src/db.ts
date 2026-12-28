import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { evaluationGroupPath, seedDatabase } from './seed.js';
import { initializePersonnel } from './participants.js';
import { initializeWecomDirectory } from './wecomDirectory.js';

const baseSchema = `
CREATE TABLE IF NOT EXISTS departments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  company TEXT NOT NULL,
  full_path TEXT NOT NULL UNIQUE,
  evaluation_group_path TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'evaluator' CHECK (role IN ('admin', 'evaluator')),
  department_id INTEGER REFERENCES departments(id),
  position TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  year INTEGER NOT NULL,
  quarter INTEGER NOT NULL CHECK (quarter BETWEEN 1 AND 4),
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'closed')),
  allow_same_department INTEGER NOT NULL DEFAULT 0,
  scores_json TEXT NOT NULL,
  items_json TEXT NOT NULL,
  result_published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS evaluation_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  short_title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  anchors_json TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS wecom_bindings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  corp_id TEXT NOT NULL,
  wecom_user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(corp_id, wecom_user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS wecom_binding_identity ON wecom_bindings(corp_id,wecom_user_id COLLATE NOCASE);
CREATE TABLE IF NOT EXISTS wecom_login_tickets (
  id TEXT PRIMARY KEY,
  corp_id TEXT NOT NULL,
  wecom_user_id TEXT,
  return_to TEXT NOT NULL DEFAULT '/',
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS wecom_ticket_expiry ON wecom_login_tickets(expires_at);
CREATE TABLE IF NOT EXISTS wecom_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT, corp_id TEXT NOT NULL, wecom_user_id TEXT NOT NULL COLLATE NOCASE,
  name TEXT NOT NULL, mobile TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL,
  UNIQUE(corp_id,wecom_user_id)
);
CREATE TABLE IF NOT EXISTS wecom_member_sessions (
  id TEXT PRIMARY KEY, member_id INTEGER NOT NULL REFERENCES wecom_members(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS wecom_member_session_expiry ON wecom_member_sessions(expires_at);
CREATE TABLE IF NOT EXISTS wecom_unmatched_mobiles (
  corp_id TEXT NOT NULL, phone TEXT NOT NULL, retry_after TEXT NOT NULL, PRIMARY KEY(corp_id,phone)
);
CREATE TABLE IF NOT EXISTS wecom_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, period_id INTEGER NOT NULL REFERENCES periods(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'period_open',
  status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '',
  available_at TEXT NOT NULL, updated_at TEXT NOT NULL, sent_at TEXT,
  UNIQUE(period_id,user_id,kind)
);
CREATE INDEX IF NOT EXISTS wecom_notice_queue ON wecom_notifications(status,available_at);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  metadata_json TEXT NOT NULL DEFAULT '{}',
  ip TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_created ON audit_logs(created_at DESC);
CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period_id INTEGER NOT NULL REFERENCES periods(id),
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by INTEGER REFERENCES users(id),
  message TEXT NOT NULL DEFAULT '',
  remaining_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS reminders_user_unread ON reminders(user_id, read_at, created_at DESC);
`;

const evaluationSchema = `
CREATE TABLE evaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period_id INTEGER NOT NULL REFERENCES periods(id),
  evaluator_id INTEGER NOT NULL REFERENCES users(id),
  target_department_id INTEGER NOT NULL REFERENCES departments(id),
  target_user_id INTEGER REFERENCES users(id),
  target_group_path TEXT NOT NULL,
  target_name TEXT NOT NULL,
  target_path TEXT NOT NULL,
  target_company TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted')),
  reason TEXT NOT NULL DEFAULT '',
  positive TEXT NOT NULL DEFAULT '',
  improvement TEXT NOT NULL DEFAULT '',
  suggestion TEXT NOT NULL DEFAULT '',
  submitted_at TEXT,
  return_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(period_id, evaluator_id, target_user_id)
);
CREATE TABLE evaluation_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  evaluation_id INTEGER NOT NULL REFERENCES evaluations(id) ON DELETE CASCADE,
  item_code TEXT NOT NULL,
  level TEXT CHECK (level IS NULL OR level IN ('excellent', 'good', 'average', 'poor')),
  score REAL,
  comment TEXT NOT NULL DEFAULT '',
  item_title TEXT NOT NULL,
  item_short_title TEXT NOT NULL,
  item_prompt TEXT NOT NULL,
  anchors_json TEXT NOT NULL,
  UNIQUE(evaluation_id, item_code)
);
`;

function tableExists(db: DatabaseSync, name: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function columns(db: DatabaseSync, table: string): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info(${table})`).all() as unknown as Array<{ name: string }>).map((row) => row.name));
}

function migrateDepartments(db: DatabaseSync): void {
  if (!columns(db, 'departments').has('evaluation_group_path')) {
    db.exec("ALTER TABLE departments ADD COLUMN evaluation_group_path TEXT NOT NULL DEFAULT ''");
  }
  db.prepare("UPDATE departments SET evaluation_group_path = full_path WHERE evaluation_group_path IS NULL OR evaluation_group_path = ''").run();
  for (const oldPath of ['天瑞公司/商务中心/销售二部/销售科', '天瑞公司/支持中心/人力资源部/招聘培训科', '天瑞公司/支持中心/人力资源部/组织发展科']) {
    db.prepare('UPDATE departments SET evaluation_group_path = ? WHERE full_path = ? AND evaluation_group_path = full_path')
      .run(evaluationGroupPath(oldPath), oldPath);
  }
}

function migrateEvaluations(db: DatabaseSync): void {
  if (!tableExists(db, 'evaluations')) {
    db.exec(evaluationSchema);
    return;
  }
  if (columns(db, 'evaluations').has('target_user_id')) return;

  // Both tables are rebuilt together so evaluation_scores never retains a foreign key to a legacy table.
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('ALTER TABLE evaluation_scores RENAME TO evaluation_scores_legacy');
    db.exec('ALTER TABLE evaluations RENAME TO evaluations_legacy');
    db.exec(evaluationSchema);
    db.exec(`INSERT INTO evaluations (
      id, period_id, evaluator_id, target_department_id, target_user_id, target_group_path,
      target_name, target_path, target_company, status, reason, positive, improvement, suggestion,
      submitted_at, return_reason, created_at, updated_at
    ) SELECT e.id, e.period_id, e.evaluator_id, e.target_department_id,
      (SELECT u.id FROM users u WHERE u.department_id = e.target_department_id AND u.role = 'evaluator' AND u.is_active = 1 ORDER BY u.id LIMIT 1),
      COALESCE((SELECT NULLIF(d.evaluation_group_path, '') FROM departments d WHERE d.id = e.target_department_id), e.target_path),
      e.target_name, e.target_path, e.target_company, e.status, e.reason, e.positive, e.improvement, e.suggestion,
      e.submitted_at, e.return_reason, e.created_at, e.updated_at
      FROM evaluations_legacy e`);
    db.exec(`INSERT INTO evaluation_scores (
      id, evaluation_id, item_code, level, score, comment, item_title, item_short_title, item_prompt, anchors_json
    ) SELECT id, evaluation_id, item_code, level, score, comment, item_title, item_short_title, item_prompt, anchors_json
      FROM evaluation_scores_legacy`);
    db.exec('DROP TABLE evaluation_scores_legacy; DROP TABLE evaluations_legacy;');
    const violations = db.prepare('PRAGMA foreign_key_check').all();
    if (violations.length) throw new Error('评价数据迁移后的外键校验失败');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.exec('PRAGMA foreign_keys = ON');
    throw error;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

const evaluationIndexes = `
CREATE INDEX IF NOT EXISTS evaluations_period_status ON evaluations(period_id, status);
CREATE INDEX IF NOT EXISTS evaluations_target_user ON evaluations(period_id, target_user_id, status);
CREATE INDEX IF NOT EXISTS evaluations_target_group ON evaluations(period_id, target_group_path, status);
CREATE INDEX IF NOT EXISTS evaluations_target ON evaluations(period_id, target_department_id, status);
CREATE INDEX IF NOT EXISTS scores_evaluation ON evaluation_scores(evaluation_id);
`;

const periodSchemaColumns: Array<[string, string]> = [
  ['id', 'INTEGER PRIMARY KEY AUTOINCREMENT'],
  ['name', 'TEXT NOT NULL'],
  ['year', 'INTEGER NOT NULL'],
  ['quarter', 'INTEGER NOT NULL CHECK (quarter BETWEEN 1 AND 4)'],
  ['start_at', 'TEXT NOT NULL'],
  ['end_at', 'TEXT NOT NULL'],
  ['status', "TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'closed'))"],
  ['allow_same_department', 'INTEGER NOT NULL DEFAULT 0'],
  ['scores_json', 'TEXT NOT NULL'],
  ['items_json', 'TEXT NOT NULL'],
  ['result_published_at', 'TEXT'],
  ['created_at', 'TEXT NOT NULL'],
  ['updated_at', 'TEXT NOT NULL'],
];

// initializePersonnel() 会在启动时补充这些列，重建 periods 表时需一并保留。
const periodPersonnelColumns: Array<[string, string]> = [
  ['participants_configured', 'INTEGER NOT NULL DEFAULT 0'],
  ['participant_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['personnel_groups_json', "TEXT NOT NULL DEFAULT '[]'"],
];

function hasYearQuarterUniqueIndex(db: DatabaseSync): boolean {
  const indexes = db.prepare("PRAGMA index_list('periods')").all() as unknown as Array<{ name: string; unique: number }>;
  return indexes.some((index) => {
    if (!index.unique) return false;
    const quotedName = String(index.name).replaceAll("'", "''");
    const indexColumns = (db.prepare(`PRAGMA index_info('${quotedName}')`).all() as unknown as Array<{ name: string }>)
      .map((row) => row.name);
    return indexColumns.length === 2 && indexColumns.includes('year') && indexColumns.includes('quarter');
  });
}

function migratePeriods(db: DatabaseSync): void {
  if (!tableExists(db, 'periods') || !hasYearQuarterUniqueIndex(db)) return;
  const existing = columns(db, 'periods');
  const definitions = [...periodSchemaColumns, ...periodPersonnelColumns.filter(([name]) => existing.has(name))];
  const copyColumns = definitions.map(([name]) => name).filter((name) => existing.has(name));
  const columnList = copyColumns.join(', ');
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DROP TABLE IF EXISTS periods_migration');
    db.exec(`CREATE TABLE periods_migration (${definitions.map(([name, definition]) => `${name} ${definition}`).join(', ')})`);
    db.exec(`INSERT INTO periods_migration (${columnList}) SELECT ${columnList} FROM periods`);
    db.exec('DROP TABLE periods');
    db.exec('ALTER TABLE periods_migration RENAME TO periods');
    const violations = db.prepare('PRAGMA foreign_key_check').all();
    if (violations.length) throw new Error('周期数据迁移后的外键校验失败');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.exec('PRAGMA foreign_keys = ON');
    throw error;
  }
  db.exec('PRAGMA foreign_keys = ON');
}

export function openDatabase(filename: string): DatabaseSync {
  const path = filename === ':memory:' ? filename : resolve(filename);
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(baseSchema);
  db.exec('DROP INDEX IF EXISTS one_open_period');
  migratePeriods(db);
  migrateDepartments(db);
  migrateEvaluations(db);
  db.exec(evaluationIndexes);
  seedDatabase(db);
  initializeWecomDirectory(db);
  initializePersonnel(db);
  return db;
}

export function transaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
