import type { DatabaseSync } from 'node:sqlite';
import type { AuthUser, Department, EvaluationGroup, EvaluationItem, EvaluationPerson, EvaluationTask, Period, PeriodStatus } from '@cadre/shared';
import { fail } from './http.js';
import { participantPerson, periodParticipants } from './participants.js';

export type DepartmentWithGroup = Department & { evaluationGroupPath: string };

export function toUser(row: Record<string, unknown>): AuthUser {
  return {
    id: Number(row.id), name: String(row.name), phone: row.directory_mobile == null ? (String(row.phone).startsWith('wecom:') || String(row.phone).startsWith('local:') ? '' : String(row.phone)) : String(row.directory_mobile), role: row.role as AuthUser['role'],
    departmentId: row.department_id == null ? null : Number(row.department_id),
    departmentName: row.department_name == null ? null : String(row.department_name),
    departmentPath: row.department_path == null ? null : String(row.department_path),
    company: row.company == null ? null : String(row.company), position: row.position == null ? null : String(row.position),
  };
}

export function userById(db: DatabaseSync, id: number): AuthUser | null {
  const row = db.prepare(`SELECT u.*, d.name AS department_name, d.full_path AS department_path, d.company, wd.mobile AS directory_mobile
    FROM users u LEFT JOIN departments d ON d.id = u.department_id LEFT JOIN wecom_bindings wb ON wb.user_id=u.id
    LEFT JOIN wecom_directory wd ON wd.corp_id=wb.corp_id AND wd.wecom_user_id=wb.wecom_user_id COLLATE NOCASE WHERE u.id = ?`).get(id) as Record<string, unknown> | undefined;
  return row ? toUser(row) : null;
}

export function toPeriod(row: Record<string, unknown>): Period {
  return {
    id: Number(row.id), name: String(row.name), year: Number(row.year), quarter: Number(row.quarter) as Period['quarter'],
    startAt: String(row.start_at), endAt: String(row.end_at), status: String(row.status) as PeriodStatus,
    allowSameDepartment: Boolean(row.allow_same_department),
    resultPublishedAt: row.result_published_at == null ? null : String(row.result_published_at),
    scores: JSON.parse(String(row.scores_json)), createdAt: String(row.created_at),
    participantCount: Number(row.participant_count ?? 0), personnelGroups: JSON.parse(String(row.personnel_groups_json ?? '[]')),
  };
}

export function periodById(db: DatabaseSync, id: number): Period {
  const row = db.prepare('SELECT * FROM periods WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) fail(404, '评价周期不存在');
  return toPeriod(row);
}

export function periodItems(db: DatabaseSync, id: number): EvaluationItem[] {
  const row = db.prepare('SELECT items_json FROM periods WHERE id = ?').get(id) as { items_json: string } | undefined;
  if (!row) fail(404, '评价周期不存在');
  return JSON.parse(row.items_json) as EvaluationItem[];
}

export function departmentById(db: DatabaseSync, id: number, includeInactive = true): DepartmentWithGroup {
  const row = db.prepare(`SELECT * FROM departments WHERE id = ? ${includeInactive ? '' : 'AND is_active = 1'}`)
    .get(id) as Record<string, unknown> | undefined;
  if (!row) fail(404, '部门不存在或已停用');
  return toDepartment(db, row);
}

export function toDepartment(db: DatabaseSync, row: Record<string, unknown>): DepartmentWithGroup {
  const leaders = db.prepare(`SELECT id, name, position FROM users
    WHERE department_id = ? AND is_active = 1 AND role = 'evaluator' ORDER BY id`).all(Number(row.id)) as unknown as Department['leaders'];
  const fullPath = String(row.full_path);
  return {
    id: Number(row.id), name: String(row.name), company: String(row.company), fullPath,
    evaluationGroupPath: String(row.evaluation_group_path || fullPath),
    sortOrder: Number(row.sort_order), isActive: Boolean(row.is_active), leaders,
  };
}

export function listDepartments(db: DatabaseSync, activeOnly = false): DepartmentWithGroup[] {
  const rows = db.prepare(`SELECT * FROM departments ${activeOnly ? 'WHERE is_active = 1' : ''} ORDER BY sort_order, id`)
    .all() as unknown as Array<Record<string, unknown>>;
  return rows.map((row) => toDepartment(db, row));
}

export function groupPathForUser(db: DatabaseSync, userId: number, periodId?: number): string {
  if (periodId !== undefined) return participantPerson(db, periodId, userId).groupPath;
  const row = db.prepare(`SELECT COALESCE(NULLIF(d.evaluation_group_path, ''), d.full_path) AS group_path
    FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = ? AND u.role = 'evaluator'`)
    .get(userId) as { group_path: string } | undefined;
  if (!row) fail(404, '评价人或所属部门不存在');
  return String(row.group_path);
}

export function evaluationPersonById(db: DatabaseSync, id: number, activeOnly = false, periodId?: number): EvaluationPerson {
  if (periodId !== undefined) return participantPerson(db, periodId, id);
  const row = db.prepare(`SELECT u.id, u.name, u.position, u.department_id, d.name AS department_name,
      d.full_path AS department_path, d.company, COALESCE(NULLIF(d.evaluation_group_path, ''), d.full_path) AS group_path
    FROM users u JOIN departments d ON d.id = u.department_id
    WHERE u.id = ? AND u.role = 'evaluator' ${activeOnly ? 'AND u.is_active = 1 AND d.is_active = 1' : ''}`)
    .get(id) as Record<string, unknown> | undefined;
  if (!row) fail(404, activeOnly ? '被评价人不存在、已停用或不是评价人' : '被评价人不存在');
  const groupPath = String(row.group_path);
  return {
    id: Number(row.id), name: String(row.name), position: String(row.position), departmentId: Number(row.department_id),
    departmentName: String(row.department_name), departmentPath: String(row.department_path), company: String(row.company),
    groupPath, groupName: groupPath.split('/').at(-1) ?? groupPath,
  };
}

export function evaluationGroupByPath(db: DatabaseSync, path: string, periodId?: number): EvaluationGroup {
  if (periodId !== undefined) return { key: path, name: path.split('/').at(-1) ?? path, company: path.split('/')[0] ?? '', fullPath: path,
    leaders: periodParticipants(db, periodId).filter((person) => person.groupPath === path).map((person) => ({ id: person.id, name: person.name, position: person.position })) };
  const leaders = db.prepare(`SELECT u.id, u.name, u.position FROM users u JOIN departments d ON d.id = u.department_id
    WHERE COALESCE(NULLIF(d.evaluation_group_path, ''), d.full_path) = ? AND u.role = 'evaluator' AND u.is_active = 1 AND d.is_active = 1
    ORDER BY u.id`).all(path) as unknown as EvaluationGroup['leaders'];
  return { key: path, name: path.split('/').at(-1) ?? path, company: path.split('/')[0] ?? '', fullPath: path, leaders };
}

export function listEvaluationGroups(db: DatabaseSync, periodId?: number): EvaluationGroup[] {
  if (periodId !== undefined) return [...new Set(periodParticipants(db, periodId).map((person) => person.groupPath))].map((path) => evaluationGroupByPath(db, path, periodId));
  const rows = db.prepare(`SELECT COALESCE(NULLIF(d.evaluation_group_path, ''), d.full_path) AS group_path, MIN(d.sort_order) AS sort_order
    FROM departments d WHERE d.is_active = 1 AND EXISTS (
      SELECT 1 FROM users u WHERE u.department_id = d.id AND u.role = 'evaluator' AND u.is_active = 1)
    GROUP BY group_path ORDER BY sort_order, group_path`).all() as unknown as Array<{ group_path: string }>;
  return rows.map((row) => evaluationGroupByPath(db, String(row.group_path)));
}

export function groupAsDepartment(group: EvaluationGroup): Department {
  return { id: 0, name: group.name, company: group.company, fullPath: group.fullPath,
    sortOrder: 0, isActive: true, leaders: group.leaders };
}

export function tasksForUser(db: DatabaseSync, periodId: number, userId: number): EvaluationTask[] {
  const period = periodById(db, periodId);
  const roster = periodParticipants(db, periodId);
  const evaluator = roster.find((person) => person.id === userId);
  if (!evaluator) fail(403, '您不在本期参与名单中');
  const evaluatorGroup = evaluator.groupPath;
  const people = new Map(roster.map(({ phone: _phone, sortOrder: _sortOrder, ...person }) => [person.id, person]));
  const groups = new Map([...new Set(roster.map((person) => person.groupPath))].map((path) => [path, {
    key: path, name: path.split('/').at(-1) ?? path, company: path.split('/')[0] ?? '', fullPath: path,
    leaders: roster.filter((person) => person.groupPath === path).map((person) => ({ id: person.id, name: person.name, position: person.position })),
  }]));
  const rows = db.prepare(`SELECT p.user_id AS target_user_id, e.id AS evaluation_id, e.status AS evaluation_status,
      e.updated_at AS evaluation_updated_at,
      (SELECT CASE WHEN e.status = 'submitted' THEN SUM(s.score) ELSE NULL END FROM evaluation_scores s WHERE s.evaluation_id = e.id) AS total_score
    FROM period_participants p
    LEFT JOIN evaluations e ON e.target_user_id = p.user_id AND e.period_id = ? AND e.evaluator_id = ?
    WHERE p.period_id = ? AND p.user_id != ? AND (? = 1 OR p.group_path != ?)
    ORDER BY p.sort_order, p.department_id, p.user_id`).all(periodId, userId, periodId, userId, period.allowSameDepartment ? 1 : 0, evaluatorGroup) as unknown as Array<Record<string, unknown>>;
  return rows.map((row) => {
    const targetUserId = Number(row.target_user_id);
    const person = people.get(targetUserId)!;
    return {
      periodId, targetUserId, person, group: groups.get(person.groupPath)!,
      evaluationId: row.evaluation_id == null ? null : Number(row.evaluation_id),
      status: row.evaluation_status == null ? 'not_started' : String(row.evaluation_status) as EvaluationTask['status'],
      totalScore: row.total_score == null ? null : Number(row.total_score),
      updatedAt: row.evaluation_updated_at == null ? null : String(row.evaluation_updated_at),
    };
  });
}

export function rounded(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
