import type { DatabaseSync } from 'node:sqlite';
import type { EvaluationPerson, PeriodParticipant } from '@cadre/shared';
import { fail, now } from './http.js';

type SourceGroup = { id: number; name: string };

export function activeCadreIds(db: DatabaseSync): number[] {
  return (db.prepare(`SELECT u.id FROM users u JOIN departments d ON d.id = u.department_id
    WHERE u.role = 'evaluator' AND u.is_active = 1 AND d.is_active = 1 ORDER BY d.sort_order, d.id, u.id`).all() as Array<{ id: number }>).map((row) => Number(row.id));
}

export function idList(value: unknown, label: string): number[] {
  if (!Array.isArray(value) || value.length > 2000 || value.some((id) => !Number.isSafeInteger(id) || Number(id) <= 0)) fail(400, `${label}格式不正确`);
  return [...new Set(value.map(Number))];
}

function snapshot(db: DatabaseSync, userId: number): Record<string, unknown> | undefined {
  return db.prepare(`SELECT u.id AS user_id, u.name, CASE WHEN wd.id IS NOT NULL THEN wd.mobile WHEN u.phone LIKE 'wecom:%' OR u.phone LIKE 'local:%' THEN '' ELSE u.phone END AS phone, u.position, u.department_id,
    d.name AS department_name, d.full_path AS department_path, d.company, d.sort_order,
    COALESCE(NULLIF(d.evaluation_group_path, ''), d.full_path) AS group_path
    FROM users u JOIN departments d ON d.id = u.department_id
    LEFT JOIN wecom_bindings wb ON wb.user_id=u.id LEFT JOIN wecom_directory wd ON wd.corp_id=wb.corp_id AND wd.wecom_user_id=wb.wecom_user_id COLLATE NOCASE
    WHERE u.id = ?`).get(userId) as Record<string, unknown> | undefined;
}

function replaceRoster(db: DatabaseSync, periodId: number, ids: number[], groups: SourceGroup[], preserveExisting = false): void {
  // 已开启周期只增删成员，保留留任成员在开启时的姓名、部门与互评组快照。
  const retained = preserveExisting ? new Set(periodParticipants(db, periodId).map((person) => person.id)) : new Set<number>();
  if (preserveExisting) db.prepare(`DELETE FROM period_participants WHERE period_id = ? AND user_id NOT IN (${ids.map(() => '?').join(',')})`).run(periodId, ...ids);
  else db.prepare('DELETE FROM period_participants WHERE period_id = ?').run(periodId);
  const insert = db.prepare(`INSERT INTO period_participants
    (period_id, user_id, name, phone, position, department_id, department_name, department_path, company, group_path, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  let count = 0;
  for (const id of ids) {
    if (retained.has(id)) { count++; continue; }
    const row = snapshot(db, id);
    if (!row) continue;
    insert.run(periodId, id, String(row.name), String(row.phone), String(row.position ?? ''), Number(row.department_id),
      String(row.department_name), String(row.department_path), String(row.company), String(row.group_path), Number(row.sort_order));
    count++;
  }
  db.prepare('UPDATE periods SET participants_configured = 1, participant_count = ?, personnel_groups_json = ? WHERE id = ?')
    .run(count, JSON.stringify(groups), periodId);
}

export function initializePersonnel(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS personnel_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, description TEXT NOT NULL DEFAULT '',
    is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS personnel_group_members (
    group_id INTEGER NOT NULL REFERENCES personnel_groups(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(group_id,user_id)
  );
  CREATE TABLE IF NOT EXISTS period_participants (
    period_id INTEGER NOT NULL REFERENCES periods(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id), name TEXT NOT NULL, phone TEXT NOT NULL,
    position TEXT NOT NULL, department_id INTEGER NOT NULL, department_name TEXT NOT NULL,
    department_path TEXT NOT NULL, company TEXT NOT NULL, group_path TEXT NOT NULL, sort_order INTEGER NOT NULL,
    PRIMARY KEY(period_id,user_id)
  );
  CREATE INDEX IF NOT EXISTS period_participant_user ON period_participants(user_id,period_id);`);
  const columns = new Set((db.prepare('PRAGMA table_info(periods)').all() as Array<{ name: string }>).map((row) => row.name));
  for (const [name, definition] of Object.entries({ participants_configured: 'INTEGER NOT NULL DEFAULT 0', participant_count: 'INTEGER NOT NULL DEFAULT 0', personnel_groups_json: "TEXT NOT NULL DEFAULT '[]'", allow_same_department: 'INTEGER NOT NULL DEFAULT 0' })) {
    if (!columns.has(name)) db.exec(`ALTER TABLE periods ADD COLUMN ${name} ${definition}`);
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare("SELECT 1 FROM settings WHERE key = 'personnel_groups_initialized'").get()) {
      const timestamp = now();
      const result = db.prepare('INSERT OR IGNORE INTO personnel_groups(name,description,created_at,updated_at) VALUES(?,?,?,?)')
        .run('干部人员名单', '原有干部人员，后续可自行维护成员。', timestamp, timestamp);
      const group = db.prepare('SELECT id FROM personnel_groups WHERE name = ?').get('干部人员名单') as { id: number };
      const insert = db.prepare('INSERT OR IGNORE INTO personnel_group_members(group_id,user_id) VALUES(?,?)');
      for (const id of activeCadreIds(db)) insert.run(Number(group.id || result.lastInsertRowid), id);
      db.prepare("INSERT INTO settings(key,value) VALUES('personnel_groups_initialized','true')").run();
    }
    const legacy = db.prepare('SELECT id FROM periods WHERE participants_configured = 0').all() as Array<{ id: number }>;
    for (const period of legacy) {
      const historical = db.prepare('SELECT evaluator_id AS id FROM evaluations WHERE period_id = ? UNION SELECT target_user_id AS id FROM evaluations WHERE period_id = ? AND target_user_id IS NOT NULL')
        .all(period.id, period.id) as Array<{ id: number }>;
      replaceRoster(db, Number(period.id), [...new Set([...activeCadreIds(db), ...historical.map((row) => Number(row.id))])], []);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

export function savePeriodRoster(db: DatabaseSync, periodId: number, body: Record<string, unknown>): void {
  const current = db.prepare('SELECT status, personnel_groups_json FROM periods WHERE id = ?').get(periodId) as { status: string; personnel_groups_json: string } | undefined;
  if (!current) fail(404, '评价周期不存在');
  const preserveExisting = current.status !== 'draft';
  const retained = new Set(preserveExisting ? periodParticipants(db, periodId).map((person) => person.id) : []);
  let groups: SourceGroup[] = JSON.parse(current.personnel_groups_json);
  if (body.personnelGroupIds !== undefined) {
    const previousGroups = groups;
    groups = idList(body.personnelGroupIds, '人员组').map((id) => {
      const group = db.prepare('SELECT id,name FROM personnel_groups WHERE id = ? AND is_active = 1').get(id) as SourceGroup | undefined;
      const previous = preserveExisting ? previousGroups.find((entry) => entry.id === id) : undefined;
      if (previous) return previous;
      if (!group) fail(400, '所选人员组不存在或已停用');
      return { id: Number(group.id), name: group.name };
    });
  }
  let ids: number[];
  if (body.participantIds !== undefined) ids = idList(body.participantIds, '参与人员');
  else if (body.personnelGroupIds !== undefined) {
    const members = db.prepare('SELECT user_id FROM personnel_group_members WHERE group_id = ?');
    const active = new Set(activeCadreIds(db));
    ids = [...new Set(groups.flatMap((group) => (members.all(group.id) as Array<{ user_id: number }>).map((row) => Number(row.user_id))))].filter((id) => active.has(id));
  } else ids = activeCadreIds(db);
  if (!ids.length) fail(400, '请至少选择一名参与评价的干部');
  const allowed = new Set(activeCadreIds(db));
  if (ids.some((id) => !allowed.has(id) && !retained.has(id))) fail(400, '新增参与人员必须是干部名单中已启用且所属部门已启用的评价人');
  replaceRoster(db, periodId, ids, groups, preserveExisting);
}

export function validateOpenedRoster(db: DatabaseSync, periodId: number): void {
  const roster = periodParticipants(db, periodId);
  const current = db.prepare('SELECT allow_same_department FROM periods WHERE id = ?').get(periodId) as { allow_same_department: number };
  if (roster.length < 2) fail(409, '已开启的周期至少需要两名参与人员');
  if (!Boolean(current.allow_same_department) && new Set(roster.map((person) => person.groupPath)).size < 2) fail(409, '不允许同部门互评时，至少需要两名来自不同互评组的参与人员');
}

/** 与名单变更处于同一事务中，删除移出人员或不再允许的同组评价及其评分。 */
export function removeExcludedParticipantData(db: DatabaseSync, periodId: number): number {
  const result = db.prepare(`DELETE FROM evaluations WHERE period_id = ? AND (
    evaluator_id NOT IN (SELECT user_id FROM period_participants WHERE period_id = ?)
    OR (target_user_id IS NOT NULL AND target_user_id NOT IN (SELECT user_id FROM period_participants WHERE period_id = ?))
    OR EXISTS (SELECT 1 FROM periods p
      JOIN period_participants a ON a.period_id = p.id
      JOIN period_participants b ON b.period_id = p.id AND b.group_path = a.group_path
      WHERE p.id = evaluations.period_id AND p.allow_same_department = 0
        AND a.user_id = evaluations.evaluator_id AND b.user_id = evaluations.target_user_id))`)
    .run(periodId, periodId, periodId);
  db.prepare('DELETE FROM reminders WHERE period_id = ? AND user_id NOT IN (SELECT user_id FROM period_participants WHERE period_id = ?)').run(periodId, periodId);
  db.prepare('DELETE FROM wecom_notifications WHERE period_id = ? AND user_id NOT IN (SELECT user_id FROM period_participants WHERE period_id = ?)').run(periodId, periodId);
  return Number(result.changes);
}

export function periodParticipants(db: DatabaseSync, periodId: number): PeriodParticipant[] {
  const rows = db.prepare('SELECT * FROM period_participants WHERE period_id = ? ORDER BY sort_order,department_id,user_id').all(periodId) as Array<Record<string, unknown>>;
  return rows.map((row) => ({ id: Number(row.user_id), name: String(row.name), phone: String(row.phone), position: String(row.position),
    departmentId: Number(row.department_id), departmentName: String(row.department_name), departmentPath: String(row.department_path),
    company: String(row.company), groupPath: String(row.group_path), groupName: String(row.group_path).split('/').at(-1) ?? '', sortOrder: Number(row.sort_order) }));
}

export function participantPerson(db: DatabaseSync, periodId: number, userId: number): EvaluationPerson {
  const participant = periodParticipants(db, periodId).find((person) => person.id === userId);
  if (!participant) fail(403, '您或所选人员不在本期参与名单中');
  const { phone: _phone, sortOrder: _sortOrder, ...person } = participant;
  return person;
}

export function freezePeriodRoster(db: DatabaseSync, periodId: number): void {
  const ids = periodParticipants(db, periodId).map((person) => person.id);
  const current = db.prepare('SELECT personnel_groups_json, allow_same_department FROM periods WHERE id = ?').get(periodId) as { personnel_groups_json: string; allow_same_department: number };
  savePeriodRoster(db, periodId, { participantIds: ids });
  db.prepare('UPDATE periods SET personnel_groups_json = ? WHERE id = ?').run(current.personnel_groups_json, periodId);
  const roster = periodParticipants(db, periodId);
  if (roster.length < 2) fail(409, '开启周期至少需要两名参与人员');
  if (!Boolean(current.allow_same_department) && new Set(roster.map((person) => person.groupPath)).size < 2) fail(409, '开启周期至少需要两名来自不同互评组的参与人员');
}
