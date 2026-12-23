import type { DatabaseSync } from 'node:sqlite';
import type { AuthUser } from '@cadre/shared';
import { toUser } from './domain.js';
import { fail, now } from './http.js';
import { evaluationGroupPath } from './seed.js';
import { bindWecomUser } from './wecomBinding.js';
import { isWecomUserId } from './wecom.js';
import type { WecomDirectory, WecomService } from './wecom.js';

interface DirectoryRow {
  id: number; corp_id: string; wecom_user_id: string; name: string; mobile: string; position: string;
  department_id: number; department_name: string; department_path: string; company: string; status: number; is_present: number; department_active?: number;
}
export interface DirectoryUser extends AuthUser { isActive: boolean; departmentActive: boolean; directoryManaged?: boolean; directoryStatus?: number }
const pending = new WeakMap<DatabaseSync, Promise<ReturnType<typeof directoryStatus>>>();

export function initializeWecomDirectory(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS wecom_directory (
    id INTEGER PRIMARY KEY AUTOINCREMENT, corp_id TEXT NOT NULL, wecom_user_id TEXT NOT NULL COLLATE NOCASE,
    name TEXT NOT NULL, mobile TEXT NOT NULL DEFAULT '', position TEXT NOT NULL DEFAULT '',
    department_id INTEGER NOT NULL REFERENCES departments(id), department_name TEXT NOT NULL,
    department_path TEXT NOT NULL, company TEXT NOT NULL, status INTEGER NOT NULL DEFAULT 1,
    is_present INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL, UNIQUE(corp_id,wecom_user_id)
  );
  CREATE INDEX IF NOT EXISTS wecom_directory_name ON wecom_directory(corp_id,name);`);
}

const directoryActive = (row: DirectoryRow) => Boolean(row.is_present) && [1, 4].includes(Number(row.status));
function directoryForUser(db: DatabaseSync, userId: number): DirectoryRow | undefined {
  return db.prepare(`SELECT d.* FROM wecom_bindings b JOIN wecom_directory d ON d.corp_id=b.corp_id AND d.wecom_user_id=b.wecom_user_id COLLATE NOCASE WHERE b.user_id=?`)
    .get(userId) as unknown as DirectoryRow | undefined;
}
export function isDirectoryManaged(db: DatabaseSync, userId: number): boolean { return Boolean(directoryForUser(db, userId)); }
export function adminUser(db: DatabaseSync, row: Record<string, unknown>): DirectoryUser {
  const directory = directoryForUser(db, Number(row.id));
  return { ...toUser(row), wecomUserId: row.wecom_user_id == null ? null : String(row.wecom_user_id),
    isActive: Boolean(row.is_active) && (!directory || directoryActive(directory)), departmentActive: row.department_active === undefined || Boolean(row.department_active),
    ...(directory ? { directoryManaged: true, name: directory.name, phone: directory.mobile,
      position: directory.position, departmentId: Number(directory.department_id), departmentName: directory.department_name,
      departmentPath: directory.department_path, company: directory.company, directoryStatus: Number(directory.status) } : {}) };
}
export function directoryOnlyUsers(db: DatabaseSync): DirectoryUser[] {
  const rows = db.prepare(`SELECT d.*,p.is_active AS department_active FROM wecom_directory d JOIN departments p ON p.id=d.department_id WHERE d.is_present=1 AND NOT EXISTS
    (SELECT 1 FROM wecom_bindings b WHERE b.corp_id=d.corp_id AND b.wecom_user_id=d.wecom_user_id COLLATE NOCASE) ORDER BY d.company,d.department_path,d.name,d.id`).all() as unknown as DirectoryRow[];
  return rows.map((row) => ({ id: -Number(row.id), role: 'visitor', name: row.name, phone: row.mobile,
    wecomUserId: row.wecom_user_id, position: row.position, departmentId: Number(row.department_id), departmentName: row.department_name,
    departmentPath: row.department_path, company: row.company, isActive: directoryActive(row), departmentActive: Boolean(row.department_active),
    directoryManaged: true, directoryStatus: Number(row.status) }));
}

export function directoryStatus(db: DatabaseSync, corpId: string) {
  const total = Number(db.prepare('SELECT COUNT(*) AS n FROM wecom_directory WHERE corp_id=? AND is_present=1').get(corpId)!.n);
  const syncedAt = db.prepare('SELECT value FROM settings WHERE key=?').get(`wecom_directory_synced:${corpId}`) as { value: string } | undefined;
  const unmatched = db.prepare(`SELECT u.id,u.name FROM users u WHERE u.role='evaluator' AND u.is_active=1 AND NOT EXISTS
    (SELECT 1 FROM wecom_bindings b WHERE b.user_id=u.id AND b.corp_id=?) ORDER BY u.id`).all(corpId);
  return { total, syncedAt: syncedAt?.value ?? null, unmatched };
}

/** Save only a complete directory response. Existing evaluation/period snapshots are never touched. */
export function applyWecomDirectory(db: DatabaseSync, corpId: string, source: WecomDirectory) {
  if (!source.departments.length || !source.members.length) fail(502, '企业微信通讯录为空，本次同步未保存');
  const departments = new Map(source.departments.map((department) => [Number(department.id), department]));
  const paths = new Map<number, string>();
  function pathFor(id: number, seen = new Set<number>()): string[] {
    const item = departments.get(id);
    if (!item || seen.has(id) || !item.name?.trim()) fail(502, '企业微信部门结构不完整，本次同步未保存');
    seen.add(id);
    return item.parentid && departments.has(item.parentid) ? [...pathFor(item.parentid, seen), item.name.trim()] : [item.name.trim()];
  }
  for (const id of departments.keys()) {
    const parts = pathFor(id); paths.set(id, (parts.length > 1 ? parts.slice(1) : parts).join('/'));
  }
  const identities = new Set<string>();
  for (const member of source.members) {
    if (!isWecomUserId(member.userid) || !member.name?.trim() || identities.has(member.userid.toLowerCase()) || !member.department?.some((id) => departments.has(Number(id)))) fail(502, '企业微信成员资料不完整或重复，本次同步未保存');
    identities.add(member.userid.toLowerCase());
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    const timestamp = now();
    const localDepartments = new Map<number, number>();
    let nextOrder = Number(db.prepare('SELECT COALESCE(MAX(sort_order),0) AS n FROM departments').get()!.n);
    for (const [id, department] of departments) {
      const fullPath = paths.get(id)!;
      db.prepare(`INSERT INTO departments(name,company,full_path,evaluation_group_path,sort_order,is_active,created_at,updated_at) VALUES(?,?,?,?,?,1,?,?)
        ON CONFLICT(full_path) DO UPDATE SET name=excluded.name,company=excluded.company,updated_at=excluded.updated_at`)
        .run(department.name.trim(), fullPath.split('/')[0], fullPath, evaluationGroupPath(fullPath), ++nextOrder, timestamp, timestamp);
      localDepartments.set(id, Number(db.prepare('SELECT id FROM departments WHERE full_path=?').get(fullPath)!.id));
    }
    db.prepare('UPDATE wecom_directory SET is_present=0 WHERE corp_id=?').run(corpId);
    const upsert = db.prepare(`INSERT INTO wecom_directory(corp_id,wecom_user_id,name,mobile,position,department_id,department_name,department_path,company,status,is_present,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,1,?) ON CONFLICT(corp_id,wecom_user_id) DO UPDATE SET name=excluded.name,mobile=excluded.mobile,position=excluded.position,
      department_id=excluded.department_id,department_name=excluded.department_name,department_path=excluded.department_path,company=excluded.company,status=excluded.status,is_present=1,updated_at=excluded.updated_at`);
    for (const member of source.members) {
      const departmentId = member.main_department && member.department.includes(member.main_department) && departments.has(member.main_department)
        ? member.main_department : member.department.find((id) => departments.has(id))!;
      const fullPath = paths.get(departmentId)!;
      upsert.run(corpId, member.userid, member.name.trim(), member.mobile?.trim() ?? '', member.position?.trim() ?? '', localDepartments.get(departmentId)!,
        departments.get(departmentId)!.name.trim(), fullPath, fullPath.split('/')[0], member.status ?? 1, timestamp);
    }
    // Legacy cadre records can be reconciled by a unique directory name AND matching organization.
    // This runs only during an administrator-authorized sync, never against a login's claimed name.
    const locals = db.prepare(`SELECT u.id,u.name,u.phone,d.full_path FROM users u LEFT JOIN departments d ON d.id=u.department_id
      WHERE u.role='evaluator' AND NOT EXISTS(SELECT 1 FROM wecom_bindings b WHERE b.user_id=u.id)`).all() as Array<{ id: number; name: string; phone: string; full_path: string }>;
    const candidates = new Map<number, DirectoryRow[]>();
    for (const user of locals) {
      const mobile = db.prepare('SELECT * FROM wecom_directory WHERE corp_id=? AND is_present=1 AND mobile=? AND mobile!=?').all(corpId, user.phone, '') as unknown as DirectoryRow[];
      const names = db.prepare('SELECT * FROM wecom_directory WHERE corp_id=? AND is_present=1 AND name=?').all(corpId, user.name.trim()) as unknown as DirectoryRow[];
      candidates.set(user.id, mobile.length === 1 ? mobile : names.length === 1 && names[0].department_path === user.full_path ? names : []);
    }
    for (const user of locals) {
      const [candidate] = candidates.get(user.id)!;
      if (!candidate || [...candidates.values()].filter((items) => items[0]?.id === candidate.id).length !== 1) continue;
      if (db.prepare('SELECT 1 FROM wecom_bindings WHERE corp_id=? AND wecom_user_id=? COLLATE NOCASE').get(corpId, candidate.wecom_user_id)) continue;
      bindWecomUser(db, user.id, corpId, candidate.wecom_user_id);
    }
    const bound = db.prepare(`SELECT u.id AS local_user_id,u.phone,d.* FROM users u JOIN wecom_bindings b ON b.user_id=u.id JOIN wecom_directory d
      ON d.corp_id=b.corp_id AND d.wecom_user_id=b.wecom_user_id COLLATE NOCASE WHERE b.corp_id=? AND u.role='evaluator'`).all(corpId) as unknown as Array<DirectoryRow & { local_user_id: number; phone: string }>;
    for (const row of bound) {
      const phone = /^1[3-9]\d{9}$/.test(row.mobile) && !db.prepare('SELECT 1 FROM users WHERE phone=? AND id!=?').get(row.mobile, row.local_user_id) ? row.mobile : row.phone;
      db.prepare(`UPDATE users SET name=?,phone=?,department_id=?,position=?,is_active=CASE WHEN ?=0 THEN 0 ELSE is_active END,updated_at=? WHERE id=?`)
        .run(row.name, phone, row.department_id, row.position, directoryActive(row) ? 1 : 0, timestamp, row.local_user_id);
    }
    db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(`wecom_directory_synced:${corpId}`, timestamp);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return directoryStatus(db, corpId);
}

export function syncWecomDirectory(db: DatabaseSync, service: WecomService) {
  const existing = pending.get(db); if (existing) return existing;
  const work = service.directory().then((source) => applyWecomDirectory(db, service.config.corpId, source)).finally(() => pending.delete(db));
  pending.set(db, work); return work;
}

/** Materialize a cadre only after an admin explicitly selects an enterprise member for a group. */
export function cadreFromDirectory(db: DatabaseSync, directoryId: number): number {
  const member = db.prepare('SELECT * FROM wecom_directory WHERE id=?').get(directoryId) as unknown as DirectoryRow | undefined;
  if (!member || !directoryActive(member)) fail(400, '所选企业微信成员不存在或已停用');
  if (!db.prepare('SELECT 1 FROM departments WHERE id=? AND is_active=1').get(member.department_id)) fail(400, '所选企业微信成员的部门已停用');
  const existing = db.prepare('SELECT user_id FROM wecom_bindings WHERE corp_id=? AND wecom_user_id=? COLLATE NOCASE').get(member.corp_id, member.wecom_user_id) as { user_id: number } | undefined;
  if (existing) {
    if (!db.prepare("SELECT 1 FROM users WHERE id=? AND role='evaluator' AND is_active=1").get(existing.user_id)) fail(400, '该成员对应账号已停用或为管理员');
    return Number(existing.user_id);
  }
  const phone = /^1[3-9]\d{9}$/.test(member.mobile) && !db.prepare('SELECT 1 FROM users WHERE phone=?').get(member.mobile) ? member.mobile : `wecom:${member.id}`;
  const result = db.prepare(`INSERT INTO users(phone,name,password_hash,role,department_id,position,is_active,created_at,updated_at) VALUES(?,?,?,'evaluator',?,?,1,?,?)`)
    .run(phone, member.name, '!wecom-only', member.department_id, member.position, now(), now());
  const userId = Number(result.lastInsertRowid); bindWecomUser(db, userId, member.corp_id, member.wecom_user_id); return userId;
}

export function startDirectoryWorker(db: DatabaseSync, service: WecomService): () => Promise<void> {
  let active: Promise<unknown> | undefined;
  const tick = () => {
    if (active) return;
    active = syncWecomDirectory(db, service).catch(() => console.error('企业微信通讯录同步失败，保留上次完整数据')).finally(() => { active = undefined; });
  };
  const timer = setInterval(tick, 30 * 60_000); timer.unref(); tick();
  return async () => { clearInterval(timer); await active; };
}
