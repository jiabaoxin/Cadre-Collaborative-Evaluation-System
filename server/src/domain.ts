import type { DatabaseSync } from 'node:sqlite';
import type { AuthUser, Department, EvaluationGroup, EvaluationItem, EvaluationPerson, EvaluationTask, Period, PeriodStatus } from '@cadre/shared';
import { fail } from './http.js';

export type DepartmentWithGroup = Department & { evaluationGroupPath: string };

export function toUser(row: Record<string, unknown>): AuthUser {
  return {
    id: Number(row.id), name: String(row.name), phone: String(row.phone), role: row.role as AuthUser['role'],
    departmentId: row.department_id == null ? null : Number(row.department_id),
    departmentName: row.department_name == null ? null : String(row.department_name),
    departmentPath: row.department_path == null ? null : String(row.department_path),
    company: row.company == null ? null : String(row.company), position: row.position == null ? null : String(row.position),
  };
}

export function userById(db: DatabaseSync, id: number): AuthUser | null {
  const row = db.prepare(`SELECT u.*, d.name AS department_name, d.full_path AS department_path, d.company
    FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = ?`).get(id) as Record<string, unknown> | undefined;
  return row ? toUser(row) : null;
}

export function toPeriod(row: Record<string, unknown>): Period {
  return {
    id: Number(row.id), name: String(row.name), year: Number(row.year), quarter: Number(row.quarter) as Period['quarter'],
    startAt: String(row.start_at), endAt: String(row.end_at), status: String(row.status) as PeriodStatus,
    resultPublishedAt: row.result_published_at == null ? null : String(row.result_published_at),
    scores: JSON.parse(String(row.scores_json)), createdAt: String(row.created_at),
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

export function groupPathForUser(db: DatabaseSync, userId: number): string {
  const row = db.prepare(`SELECT COALESCE(NULLIF(d.evaluation_group_path, ''), d.full_path) AS group_path
    FROM users u JOIN departments d ON d.id = u.department_id WHERE u.id = ? AND u.role = 'evaluator'`)
    .get(userId) as { group_path: string } | undefined;
  if (!row) fail(404, '评价人或所属部门不存在');
  return String(row.group_path);
}

export function evaluationPersonById(db: DatabaseSync, id: number, activeOnly = false): EvaluationPerson {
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

export function evaluationGroupByPath(db: DatabaseSync, path: string): EvaluationGroup {
  const leaders = db.prepare(`SELECT u.id, u.name, u.position FROM users u JOIN departments d ON d.id = u.department_id
    WHERE COALESCE(NULLIF(d.evaluation_group_path, ''), d.full_path) = ? AND u.role = 'evaluator' AND u.is_active = 1 AND d.is_active = 1
    ORDER BY u.id`).all(path) as unknown as EvaluationGroup['leaders'];
  return { key: path, name: path.split('/').at(-1) ?? path, company: path.split('/')[0] ?? '', fullPath: path, leaders };
}

export function listEvaluationGroups(db: DatabaseSync): EvaluationGroup[] {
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
  const user = userById(db, userId);
  if (!user || user.role !== 'evaluator' || !user.departmentId) fail(404, '评价人不存在');
  const evaluatorGroup = groupPathForUser(db, userId);
  const rows = db.prepare(`SELECT u.id AS target_user_id, e.id AS evaluation_id, e.status AS evaluation_status,
      e.updated_at AS evaluation_updated_at,
      (SELECT CASE WHEN e.status = 'submitted' THEN SUM(s.score) ELSE NULL END FROM evaluation_scores s WHERE s.evaluation_id = e.id) AS total_score
    FROM users u JOIN departments d ON d.id = u.department_id
    LEFT JOIN evaluations e ON e.target_user_id = u.id AND e.period_id = ? AND e.evaluator_id = ?
    WHERE u.role = 'evaluator' AND u.is_active = 1 AND d.is_active = 1
      AND COALESCE(NULLIF(d.evaluation_group_path, ''), d.full_path) != ?
    ORDER BY d.sort_order, d.id, u.id`).all(periodId, userId, evaluatorGroup) as unknown as Array<Record<string, unknown>>;
  return rows.map((row) => {
    const targetUserId = Number(row.target_user_id);
    const person = evaluationPersonById(db, targetUserId, true);
    return {
      periodId, targetUserId, person, group: evaluationGroupByPath(db, person.groupPath),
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
