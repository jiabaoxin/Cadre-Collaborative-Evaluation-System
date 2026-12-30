import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { LEVELS } from '@cadre/shared';
import type { EvaluationItem, LevelKey, Period } from '@cadre/shared';
import { requireAdmin, revokeUserSessions } from '../auth.js';
import { departmentById, evaluationGroupByPath, evaluationPersonById, groupAsDepartment, groupPathForUser, listDepartments, listEvaluationGroups, periodById, periodItems, rounded, tasksForUser, toPeriod, toUser, userById } from '../domain.js';
import { transaction } from '../db.js';
import { asyncRoute, audit, bodyObject, fail, HttpError, now, pageParams, phone, requiredId, text } from '../http.js';
import { currentItems, defaultScores, DEFAULT_INITIAL_PASSWORD } from '../seed.js';
import { hashPassword } from '../security.js';
import { getEvaluation } from './evaluations.js';
import { buildResultsWorkbook } from '../resultsExport.js';
import { updateWecomBinding } from '../wecomBinding.js';
import type { WecomService } from '../wecom.js';
import { freezePeriodRoster, idList, participantPerson, periodParticipants, removeExcludedParticipantData, savePeriodRoster, validateOpenedRoster } from '../participants.js';
import { dispatchPeriodNotices, notificationSummary, queuePeriodNotices, saveWecomNotificationsEnabled, wecomNotificationsEnabled } from '../wecomNotices.js';
import { resolveWecomAccount } from '../wecomAccounts.js';
import { adminUser, directoryOnlyUsers, directoryStatus, isDirectoryManaged, syncWecomDirectory } from '../wecomDirectory.js';

const LOCAL_PHONE_PREFIX = 'local:';

/** 手机号选填：空值返回空字符串，填写了才校验格式。 */
function optionalPhone(value: unknown): string {
  if (value == null) return '';
  const raw = String(value).trim();
  return raw ? phone(raw) : '';
}

/** users.phone 有 NOT NULL UNIQUE 约束，无手机号时写入占位值，展示时统一还原为空。 */
function storedPhone(digits: string): string {
  return digits || `${LOCAL_PHONE_PREFIX}${randomUUID()}`;
}

/** 同部门互评开关：只接受布尔值，未传时使用默认值。 */
function allowSameDepartmentValue(value: unknown, fallback = false): boolean {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') fail(400, '同部门互评开关必须为布尔值');
  return value;
}

function selectedPeriod(db: DatabaseSync, req: Request): Period {
  if (req.query.periodId) return periodById(db, requiredId(String(req.query.periodId), '周期ID'));
  const row = db.prepare("SELECT * FROM periods ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, id DESC LIMIT 1")
    .get() as Record<string, unknown> | undefined;
  if (!row) fail(404, '评价周期不存在');
  return toPeriod(row);
}

function allPeriods(db: DatabaseSync): Period[] {
  const rows = db.prepare('SELECT * FROM periods ORDER BY year DESC, quarter DESC, id DESC').all() as unknown as Array<Record<string, unknown>>;
  return rows.map(toPeriod);
}

function ensurePeriodNameAvailable(db: DatabaseSync, year: number, quarter: number, name: string, excludeId?: number): void {
  const row = excludeId === undefined
    ? db.prepare('SELECT id FROM periods WHERE year = ? AND quarter = ? AND name = ?').get(year, quarter, name)
    : db.prepare('SELECT id FROM periods WHERE year = ? AND quarter = ? AND name = ? AND id != ?').get(year, quarter, name, excludeId);
  if (row) fail(409, '周期名称与历史周期冲突');
}

function booleanValue(value: unknown, fallback = true): boolean {
  if (value == null) return fallback;
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === '1' || value === 'true') return true;
  if (value === 0 || value === '0' || value === 'false') return false;
  fail(400, '启停状态格式不正确');
}

function roleValue(value: unknown): 'admin' | 'evaluator' {
  if (value !== 'admin' && value !== 'evaluator') fail(400, '角色只能是admin或evaluator');
  return value;
}

function validateScores(value: unknown): Record<LevelKey, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, '评分配置格式不正确');
  const input = value as Record<string, unknown>;
  const scores = {} as Record<LevelKey, number>;
  for (const level of LEVELS) {
    const score = Number(input[level.key]);
    if (!Number.isFinite(score) || score < 0 || score > 1000) fail(400, `${level.label}分值必须是0至1000的数字`);
    scores[level.key] = score;
  }
  if (new Set(Object.values(scores)).size !== LEVELS.length) fail(400, '四个等级的分值不能重复');
  return scores;
}

function normalizeEvaluationItem(value: unknown, index = 0): EvaluationItem {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(400, `第${index + 1}个评价项格式不正确`);
  const input = value as Record<string, unknown>;
  const code = text(input.code, '评价项编码', { required: true, max: 50 });
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(code)) fail(400, '评价项编码须以字母开头，仅含字母、数字、下划线或连字符');
  const id = input.id == null ? 0 : Number(input.id);
  if (!Number.isSafeInteger(id) || id < 0) fail(400, '评价项ID格式不正确');
  const sortOrder = input.sortOrder == null ? index + 1 : Number(input.sortOrder);
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 10000) fail(400, '评价项排序须为0至10000的整数');
  if (!input.anchors || typeof input.anchors !== 'object' || Array.isArray(input.anchors)) fail(400, `${code}的四档行为描述格式不正确`);
  const anchors = {} as Record<LevelKey, string>;
  for (const level of LEVELS) {
    anchors[level.key] = text((input.anchors as Record<string, unknown>)[level.key], `${code}的${level.label}行为描述`, { required: true, max: 2000 });
  }
  return { id, code, title: text(input.title, '评价项标题', { required: true, max: 500 }),
    shortTitle: text(input.shortTitle, '评价项简称', { required: true, max: 100 }),
    prompt: text(input.prompt, '评价项提示语', { max: 1000 }), sortOrder, anchors };
}

function validatePeriodItems(value: unknown): EvaluationItem[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 10) fail(400, '每个周期须配置1至10个评价项');
  const items = value.map((item, index) => normalizeEvaluationItem(item, index));
  if (new Set(items.map((item) => item.code)).size !== items.length) fail(400, '同一周期的评价项编码不能重复');
  return items.sort((a, b) => a.sortOrder - b.sortOrder);
}

function itemWithState(row: Record<string, unknown>): EvaluationItem & { isActive: boolean } {
  return { id: Number(row.id), code: String(row.code), title: String(row.title), shortTitle: String(row.short_title),
    prompt: String(row.prompt), sortOrder: Number(row.sort_order), anchors: JSON.parse(String(row.anchors_json)), isActive: Boolean(row.is_active) };
}

function progressForUser(db: DatabaseSync, periodId: number, userId: number) {
  const tasks = tasksForUser(db, periodId, userId);
  const submitted = tasks.filter((task) => task.status === 'submitted').length;
  const draft = tasks.filter((task) => task.status === 'draft').length;
  const notStarted = tasks.filter((task) => task.status === 'not_started').length;
  return {
    submitted, draft, notStarted, total: tasks.length,
    status: submitted === tasks.length && tasks.length > 0 ? 'submitted' : submitted + draft > 0 ? 'draft' : 'not_started',
  };
}

function requestedGroupPath(db: DatabaseSync, query: Request['query']): string | null {
  if (query.groupPath) return text(query.groupPath, '互评组路径', { required: true, max: 500 });
  if (query.departmentId) return departmentById(db, requiredId(String(query.departmentId), '部门ID')).evaluationGroupPath;
  return null;
}

function summaryRows(db: DatabaseSync, period: Period, query: Request['query']) {
  const conditions = ["e.period_id = ?", "e.status = 'submitted'"];
  const values: Array<string | number> = [period.id];
  if (query.company) { conditions.push('e.target_company = ?'); values.push(String(query.company)); }
  const groupPath = requestedGroupPath(db, query);
  if (groupPath) { conditions.push('e.target_group_path = ?'); values.push(groupPath); }
  if (query.evaluator) {
    conditions.push('(u.name LIKE ? OR u.phone LIKE ?)');
    const search = `%${String(query.evaluator).trim()}%`; values.push(search, search);
  }
  const where = conditions.join(' AND ');
  const rows = db.prepare(`SELECT e.target_group_path, COUNT(e.id) AS count,
      AVG((SELECT SUM(s.score) FROM evaluation_scores s WHERE s.evaluation_id = e.id)) AS average_total
    FROM evaluations e JOIN users u ON u.id = e.evaluator_id
    WHERE ${where} GROUP BY e.target_group_path ORDER BY e.target_group_path`).all(...values) as unknown as Array<Record<string, unknown>>;
  const itemRows = db.prepare(`SELECT e.target_group_path, s.item_code, AVG(s.score) AS average
    FROM evaluations e JOIN users u ON u.id = e.evaluator_id
    JOIN evaluation_scores s ON s.evaluation_id = e.id WHERE ${where} GROUP BY e.target_group_path, s.item_code`)
    .all(...values) as unknown as Array<{ target_group_path: string; item_code: string; average: number }>;
  const distributions = db.prepare(`SELECT e.target_group_path, s.level, COUNT(*) AS count
    FROM evaluations e JOIN users u ON u.id = e.evaluator_id
    JOIN evaluation_scores s ON s.evaluation_id = e.id WHERE ${where} GROUP BY e.target_group_path, s.level`)
    .all(...values) as unknown as Array<{ target_group_path: string; level: LevelKey; count: number }>;
  const items = periodItems(db, period.id);
  return rows.map((row) => {
    const path = String(row.target_group_path); const group = evaluationGroupByPath(db, path, period.id);
    const distribution = Object.fromEntries(LEVELS.map((level) => [level.key,
      distributions.filter((entry) => entry.target_group_path === path && entry.level === level.key)
        .reduce((sum, entry) => sum + Number(entry.count), 0)]));
    return {
      group, groupPath: path, groupName: group.name, department: groupAsDepartment(group),
      evaluationCount: Number(row.count), count: Number(row.count), averageTotal: rounded(Number(row.average_total ?? 0)),
      maxTotal: period.scores.excellent * items.length,
      items: items.map((item) => ({ itemCode: item.code, title: item.title, shortTitle: item.shortTitle,
        average: rounded(Number(itemRows.find((entry) => entry.target_group_path === path && entry.item_code === item.code)?.average ?? 0)),
        maxScore: period.scores.excellent })), distribution,
    };
  });
}

function personSummary(db: DatabaseSync, period: Period, userId: number) {
  const person = evaluationPersonById(db, userId, false, period.id);
  const group = evaluationGroupByPath(db, person.groupPath, period.id);
  const items = periodItems(db, period.id);
  const totals = db.prepare(`SELECT COUNT(*) AS count, AVG(total) AS average_total FROM (
    SELECT e.id, SUM(s.score) AS total FROM evaluations e JOIN evaluation_scores s ON s.evaluation_id = e.id
    WHERE e.period_id = ? AND e.target_user_id = ? AND e.status = 'submitted' GROUP BY e.id)`)
    .get(period.id, userId) as { count: number; average_total: number | null };
  const itemRows = db.prepare(`SELECT s.item_code, AVG(s.score) AS average FROM evaluations e
    JOIN evaluation_scores s ON s.evaluation_id = e.id
    WHERE e.period_id = ? AND e.target_user_id = ? AND e.status = 'submitted' GROUP BY s.item_code`)
    .all(period.id, userId) as unknown as Array<{ item_code: string; average: number }>;
  const levelRows = db.prepare(`SELECT s.level, COUNT(*) AS count FROM evaluations e
    JOIN evaluation_scores s ON s.evaluation_id = e.id
    WHERE e.period_id = ? AND e.target_user_id = ? AND e.status = 'submitted' GROUP BY s.level`)
    .all(period.id, userId) as unknown as Array<{ level: LevelKey; count: number }>;
  return {
    person, group, evaluationCount: Number(totals.count), count: Number(totals.count),
    averageTotal: rounded(Number(totals.average_total ?? 0)), maxTotal: period.scores.excellent * items.length,
    items: items.map((item) => ({ itemCode: item.code, title: item.title, shortTitle: item.shortTitle,
      average: rounded(Number(itemRows.find((entry) => entry.item_code === item.code)?.average ?? 0)),
      maxScore: period.scores.excellent })),
    distribution: Object.fromEntries(LEVELS.map((level) => [level.key,
      levelRows.filter((entry) => entry.level === level.key).reduce((sum, entry) => sum + Number(entry.count), 0)])),
  };
}

function detailIds(db: DatabaseSync, periodId: number, query: Request['query'], fixedGroupPath?: string): number[] {
  const conditions = ["e.period_id = ?", "e.status = 'submitted'"];
  const values: Array<string | number> = [periodId];
  const groupPath = fixedGroupPath ?? requestedGroupPath(db, query);
  if (groupPath) { conditions.push('e.target_group_path = ?'); values.push(groupPath); }
  if (query.company) { conditions.push('e.target_company = ?'); values.push(String(query.company)); }
  if (query.evaluator) {
    conditions.push('(u.name LIKE ? OR u.phone LIKE ?)');
    const search = `%${String(query.evaluator).trim()}%`; values.push(search, search);
  }
  const rows = db.prepare(`SELECT e.id FROM evaluations e JOIN users u ON u.id = e.evaluator_id
    WHERE ${conditions.join(' AND ')} ORDER BY e.target_group_path, e.target_user_id, e.submitted_at, e.id`).all(...values) as unknown as Array<{ id: number }>;
  return rows.map((row) => Number(row.id));
}

function parseCsv(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  const input = source.replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { field += '"'; i += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(field.trim()); field = ''; }
    else if (char === '\n') { row.push(field.trim()); if (row.some(Boolean)) rows.push(row); row = []; field = ''; }
    else if (char !== '\r') field += char;
  }
  row.push(field.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

export function createAdminRouter(db: DatabaseSync) {
  const router = Router();
  router.use(requireAdmin);

  router.get('/dashboard', (req, res) => {
    const period = selectedPeriod(db, req);
    const users = periodParticipants(db, period.id);
    const progress = users.map((user) => progressForUser(db, period.id, Number(user.id)));
    const submitted = progress.reduce((sum, row) => sum + row.submitted, 0);
    const draft = progress.reduce((sum, row) => sum + row.draft, 0);
    const notStarted = progress.reduce((sum, row) => sum + row.notStarted, 0);
    const expected = progress.reduce((sum, row) => sum + row.total, 0);
    res.json({ period, periods: allPeriods(db), stats: {
      evaluators: users.length, expected, submitted, draft, notStarted,
      completionRate: expected ? rounded(submitted / expected * 100) : 0,
    } });
  });

  router.get('/wecom-directory/status', (req, res) => {
    const wecom = req.app.get('wecom') as WecomService | undefined;
    res.json({ enabled: Boolean(wecom), ...(wecom ? directoryStatus(db, wecom.config.corpId) : { total: 0, syncedAt: null, unmatched: [] }) });
  });
  router.post('/wecom-directory/sync', asyncRoute(async (req, res) => {
    const wecom = req.app.get('wecom') as WecomService | undefined;
    if (!wecom) fail(503, '企业微信尚未启用');
    const result = await syncWecomDirectory(db, wecom);
    audit(db, req, '同步企业微信通讯录', 'wecom_directory', wecom.config.corpId, { total: result.total, unmatched: result.unmatched.length });
    res.json({ enabled: true, ...result });
  }));
  router.get('/users', (req, res) => {
    const conditions = ['1 = 1']; const values: Array<string | number> = [];
    if (req.query.search) {
      conditions.push('(u.name LIKE ? OR u.phone LIKE ? OR u.position LIKE ? OR d.full_path LIKE ? OR wb.wecom_user_id LIKE ?)');
      const search = `%${String(req.query.search).trim()}%`; values.push(search, search, search, search, search);
    }
    if (req.query.company) { conditions.push('d.company = ?'); values.push(String(req.query.company)); }
    if (req.query.departmentId) { conditions.push('u.department_id = ?'); values.push(Number(req.query.departmentId)); }
    if (req.query.status === 'active' || req.query.status === 'inactive') {
      conditions.push('u.is_active = ?'); values.push(req.query.status === 'active' ? 1 : 0);
    }
    const rows = db.prepare(`SELECT u.*, d.name AS department_name, d.full_path AS department_path, d.company,
        d.sort_order AS department_sort, d.is_active AS department_active, wb.wecom_user_id,
        EXISTS(SELECT 1 FROM personnel_group_members pm WHERE pm.user_id = u.id) AS in_group
      FROM users u LEFT JOIN departments d ON d.id = u.department_id
        LEFT JOIN wecom_bindings wb ON wb.user_id = u.id
      WHERE ${conditions.join(' AND ')} ORDER BY u.is_active DESC, u.role DESC, d.sort_order, u.id`).all(...values) as unknown as Array<Record<string, unknown>>;
    const search = String(req.query.search ?? '').trim().toLowerCase();
    const directory = directoryOnlyUsers(db).filter((user) => (!search || `${user.name} ${user.phone} ${user.position} ${user.departmentPath} ${user.wecomUserId}`.toLowerCase().includes(search))
      && (!req.query.company || user.company === req.query.company) && (!req.query.departmentId || user.departmentId === Number(req.query.departmentId))
      && (!['active', 'inactive'].includes(String(req.query.status)) || user.isActive === (req.query.status === 'active')));
    const all = [...rows.map((row) => ({ ...adminUser(db, row), createdAt: String(row.created_at), updatedAt: String(row.updated_at), inGroup: Boolean(row.in_group) })), ...directory];
    const page = Math.max(1, Number(req.query.page) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 100));
    const items = req.query.page || req.query.pageSize ? all.slice((page - 1) * pageSize, page * pageSize) : all;
    res.json({ items, total: all.length, page, pageSize });
  });

  router.post('/users', asyncRoute(async (req, res) => {
    const body = bodyObject(req);
    const login = optionalPhone(body.phone); const name = text(body.name, '姓名', { required: true, max: 50 });
    const role = roleValue(body.role ?? 'evaluator');
    const departmentId = body.departmentId == null || body.departmentId === '' ? null : requiredId(String(body.departmentId), '部门ID');
    if (role === 'evaluator') {
      if (!departmentId) fail(400, '评价人必须选择所属部门');
      departmentById(db, departmentId);
    }
    const password = body.password == null || body.password === '' ? DEFAULT_INITIAL_PASSWORD : text(body.password, '初始密码', { required: true });
    if (password.length < 8) fail(400, '初始密码至少8个字符');
    if (login && db.prepare('SELECT id FROM users WHERE phone = ?').get(login)) fail(409, '手机号已存在');
    const timestamp = now();
    const id = transaction(db, () => {
      const result = db.prepare(`INSERT INTO users (phone, name, password_hash, role, department_id, position, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(storedPhone(login), name, hashPassword(password), role, departmentId,
          text(body.position, '岗位', { max: 100 }), booleanValue(body.isActive) ? 1 : 0, timestamp, timestamp);
      const userId = Number(result.lastInsertRowid);
      updateWecomBinding(db, req, userId, body.wecomUserId);
      if (body.personnelGroupIds !== undefined) {
        const ids = idList(body.personnelGroupIds, '人员组');
        if (ids.length && role !== 'evaluator') fail(400, '人员组只能添加评价人');
        for (const groupId of ids) {
          if (!db.prepare('SELECT 1 FROM personnel_groups WHERE id=? AND is_active=1').get(groupId)) fail(400, '人员组不存在或已停用');
          db.prepare('INSERT INTO personnel_group_members(group_id,user_id) VALUES(?,?)').run(groupId, userId);
        }
      }
      return userId;
    });
    audit(db, req, '新增人员', 'user', id, { phone: login, name, role });
    let wecomMatch: { status: string; message: string } | undefined;
    const wecom = req.app.get('wecom') as WecomService | undefined;
    if (wecom && role === 'evaluator') {
      if (!login) {
        wecomMatch = { status: 'unbound', message: '人员已新增；未填写手机号，暂无法自动匹配企业微信，可手动填写成员账号' };
      } else {
        try {
          db.prepare('DELETE FROM wecom_unmatched_mobiles WHERE corp_id=? AND phone=?').run(wecom.config.corpId, login);
          const matched = await resolveWecomAccount(db, wecom, id);
          wecomMatch = matched ? { status: 'matched', message: '企业微信账号已匹配' } : { status: 'unbound', message: '人员已新增；企业微信账号尚未匹配，请检查手机号或手动填写成员账号' };
        } catch { wecomMatch = { status: 'failed', message: '人员已新增；企业微信账号暂未匹配，可稍后检查成员账号' }; }
      }
    }
    res.status(201).json({ user: userById(db, id), ...(wecomMatch ? { wecomMatch } : {}) });
  }));

  router.put('/users/:id', (req, res) => {
    const id = requiredId(req.params.id); const body = bodyObject(req);
    const old = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!old) fail(404, '人员不存在');
    if (isDirectoryManaged(db, id)) {
      if (body.wecomUserId !== undefined || body.name !== undefined || body.phone !== undefined || body.departmentId !== undefined || body.position !== undefined) fail(400, '该人员资料由企业微信维护，请使用同步企业微信更新');
      const role = body.role == null ? String(old.role) as 'admin' | 'evaluator' : roleValue(body.role);
      const departmentId = old.department_id == null ? null : Number(old.department_id);
      if (role === 'evaluator') { if (!departmentId) fail(400, '评价人必须选择所属部门'); departmentById(db, departmentId); }
      const active = body.isActive == null ? Boolean(old.is_active) : booleanValue(body.isActive);
      if (id === req.user!.id && (!active || role !== 'admin')) fail(409, '不能停用或降级当前管理员账号');
      const roleChanged = role !== String(old.role);
      transaction(db, () => {
        db.prepare('UPDATE users SET role=?,is_active=?,updated_at=? WHERE id=?').run(role, active ? 1 : 0, now(), id);
        if (role !== 'evaluator') db.prepare('DELETE FROM personnel_group_members WHERE user_id=?').run(id);
        if (roleChanged) revokeUserSessions(db, id);
        else if (!active) db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
        audit(db, req, '修改企业微信人员权限', 'user', id, { role, isActive: active });
      });
      res.json({ user: userById(db, id) }); return;
    }
    const oldPhone = String(old.phone);
    const currentDigits = oldPhone.startsWith(LOCAL_PHONE_PREFIX) || oldPhone.startsWith('wecom:') ? '' : oldPhone;
    const enteredPhone = body.phone == null ? currentDigits : optionalPhone(body.phone);
    const login = enteredPhone || (oldPhone.startsWith(LOCAL_PHONE_PREFIX) ? oldPhone : storedPhone(''));
    if (enteredPhone) {
      const duplicate = db.prepare('SELECT id FROM users WHERE phone = ? AND id != ?').get(enteredPhone, id);
      if (duplicate) fail(409, '手机号已存在');
    }
    const role = body.role == null ? String(old.role) as 'admin' | 'evaluator' : roleValue(body.role);
    const roleChanged = role !== String(old.role);
    const departmentId = body.departmentId === undefined ? (old.department_id == null ? null : Number(old.department_id)) :
      body.departmentId == null || body.departmentId === '' ? null : requiredId(String(body.departmentId), '部门ID');
    if (role === 'evaluator') { if (!departmentId) fail(400, '评价人必须选择所属部门'); departmentById(db, departmentId); }
    const active = body.isActive == null ? Boolean(old.is_active) : booleanValue(body.isActive);
    if (id === req.user!.id && (!active || role !== 'admin')) fail(409, '不能停用或降级当前管理员账号');
    const oldBinding = db.prepare('SELECT wecom_user_id FROM wecom_bindings WHERE user_id = ?').get(id) as { wecom_user_id: string } | undefined;
    const bindingChanged = typeof body.wecomUserId === 'string' && (oldBinding?.wecom_user_id ?? '') !== body.wecomUserId.trim();
    transaction(db, () => {
      db.prepare(`UPDATE users SET phone = ?, name = ?, role = ?, department_id = ?, position = ?, is_active = ?, updated_at = ? WHERE id = ?`)
        .run(login, body.name == null ? String(old.name) : text(body.name, '姓名', { required: true, max: 50 }), role, departmentId,
          body.position == null ? String(old.position) : text(body.position, '岗位', { max: 100 }), active ? 1 : 0, now(), id);
      updateWecomBinding(db, req, id, body.wecomUserId);
      if (role !== 'evaluator') db.prepare('DELETE FROM personnel_group_members WHERE user_id=?').run(id);
      if (roleChanged) revokeUserSessions(db, id);
      else if (!active || bindingChanged) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      audit(db, req, '修改人员', 'user', id, { phone: enteredPhone, isActive: active, ...(body.wecomUserId !== undefined ? { wecomBindingUpdated: true } : {}) });
    });
    res.json({ user: userById(db, id) });
  });

  router.post('/users/:id/reset-password', (req, res) => {
    const id = requiredId(req.params.id); const body = bodyObject(req);
    if (!db.prepare('SELECT id FROM users WHERE id = ?').get(id)) fail(404, '人员不存在');
    const password = body.password == null || body.password === '' ? DEFAULT_INITIAL_PASSWORD : text(body.password, '新密码', { required: true });
    if (password.length < 8 || password.length > 100) fail(400, '新密码长度应为8至100个字符');
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hashPassword(password), now(), id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    audit(db, req, '重置密码', 'user', id);
    res.json({ message: '密码已重置' });
  });

  router.delete('/users/:id', (req, res) => {
    const id = requiredId(req.params.id);
    if (id === req.user!.id) fail(409, '不能删除当前登录账号');
    const user = db.prepare('SELECT id, name, phone, role FROM users WHERE id = ?').get(id) as { id: number; name: string; phone: string; role: string } | undefined;
    if (!user) fail(404, '人员不存在');
    const evaluationCount = Number((db.prepare('SELECT COUNT(*) AS count FROM evaluations WHERE evaluator_id = ? OR target_user_id = ?').get(id, id) as { count: number }).count);
    if (evaluationCount > 0) fail(409, `该人员已有 ${evaluationCount} 条评价记录，无法删除，请改为停用账号`);
    if (db.prepare("SELECT 1 FROM period_participants p JOIN periods t ON t.id=p.period_id WHERE p.user_id=? AND t.status!='draft' LIMIT 1").get(id)) fail(409, '该人员已加入开启过的评价周期，无法删除，请改为停用账号');
    transaction(db, () => {
      const draftIds = (db.prepare("SELECT p.period_id FROM period_participants p JOIN periods t ON t.id=p.period_id WHERE p.user_id=? AND t.status='draft'").all(id) as unknown as Array<{ period_id: number }>).map((row) => Number(row.period_id));
      db.prepare("DELETE FROM period_participants WHERE user_id=? AND period_id IN (SELECT id FROM periods WHERE status='draft')").run(id);
      for (const periodId of draftIds) db.prepare('UPDATE periods SET participant_count=(SELECT COUNT(*) FROM period_participants WHERE period_id=?) WHERE id=?').run(periodId, periodId);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM reminders WHERE user_id = ?').run(id);
      db.prepare('UPDATE reminders SET created_by = NULL WHERE created_by = ?').run(id);
      db.prepare('UPDATE audit_logs SET actor_user_id = NULL WHERE actor_user_id = ?').run(id);
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
      audit(db, req, '删除人员', 'user', id, { name: user.name, phone: user.phone, role: user.role });
    });
    res.json({ message: '人员已删除' });
  });

  router.post('/users/import', (req, res) => {
    const source = typeof req.body === 'string' ? req.body : text(bodyObject(req).csv, 'CSV内容', { required: true, max: 2_000_000 });
    const rows = parseCsv(source);
    if (rows.length < 2) fail(400, 'CSV至少需要表头和一行数据');
    const headers = rows[0].map((header) => header.trim());
    const aliases: Record<string, string[]> = {
      name: ['name', '姓名'], phone: ['phone', '手机号', '手机'], departmentPath: ['departmentPath', 'department_path', '部门全路径', '部门路径'],
      position: ['position', '岗位', '职务'], role: ['role', '角色'], password: ['password', '初始密码'],
    };
    const index = Object.fromEntries(Object.entries(aliases).map(([key, names]) => [key, headers.findIndex((header) => names.includes(header))]));
    for (const key of ['name', 'phone', 'departmentPath']) if (index[key] < 0) fail(400, `CSV缺少${aliases[key][0]}列`);
    const errors: Array<{ line: number; row: number; error: string }> = [];
    const prepared: Array<{ line: number; name: string; phone: string; departmentId: number; position: string; role: 'admin' | 'evaluator'; password: string }> = [];
    const seen = new Set<string>();
    for (let i = 1; i < rows.length; i += 1) {
      const line = i + 1; const row = rows[i];
      try {
        const login = phone(row[index.phone]); const name = text(row[index.name], '姓名', { required: true, max: 50 });
        if (seen.has(login) || db.prepare('SELECT id FROM users WHERE phone = ?').get(login)) fail(409, '手机号已存在或在文件中重复');
        seen.add(login);
        const path = text(row[index.departmentPath], '部门全路径', { required: true });
        const department = db.prepare('SELECT id FROM departments WHERE full_path = ? AND is_active = 1').get(path) as { id: number } | undefined;
        if (!department) fail(400, '部门全路径不存在或已停用');
        const role = index.role >= 0 && row[index.role] ? roleValue(row[index.role]) : 'evaluator';
        const password = index.password >= 0 && row[index.password] ? row[index.password] : DEFAULT_INITIAL_PASSWORD;
        if (password.length < 8) fail(400, '初始密码至少8个字符');
        prepared.push({ line, name, phone: login, departmentId: Number(department.id), position: index.position >= 0 ? row[index.position] : '', role, password });
      } catch (error) { errors.push({ line, row: line, error: error instanceof Error ? error.message : '数据格式不正确' }); }
    }
    if (errors.length) { res.status(400).json({ error: 'CSV校验失败，未导入任何数据', errors }); return; }
    transaction(db, () => {
      const timestamp = now(); const statement = db.prepare(`INSERT INTO users
        (phone, name, password_hash, role, department_id, position, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`);
      for (const row of prepared) statement.run(row.phone, row.name, hashPassword(row.password), row.role, row.departmentId, row.position, timestamp, timestamp);
    });
    audit(db, req, 'CSV导入人员', 'user', '', { count: prepared.length });
    res.status(201).json({ imported: prepared.length, errors: [] });
  });

  router.get('/departments', (req, res) => {
    let items = listDepartments(db);
    const search = String(req.query.search ?? '').trim().toLowerCase();
    if (search) items = items.filter((department) => `${department.fullPath}${department.leaders.map((leader) => leader.name).join('')}`.toLowerCase().includes(search));
    res.json({ items });
  });
  router.post('/departments', (req, res) => {
    const body = bodyObject(req); const name = text(body.name, '部门名称', { required: true, max: 100 });
    const company = text(body.company, '公司名称', { required: true, max: 100 });
    const fullPath = text(body.fullPath, '部门全路径', { required: true, max: 500 });
    const evaluationGroup = body.evaluationGroupPath == null || body.evaluationGroupPath === '' ? fullPath : text(body.evaluationGroupPath, '互评组路径', { required: true, max: 500 });
    if (db.prepare('SELECT id FROM departments WHERE full_path = ?').get(fullPath)) fail(409, '部门全路径已存在');
    const timestamp = now();
    const autoSortOrder = Number((db.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next FROM departments').get() as { next: number }).next);
    const sortOrder = body.sortOrder == null || body.sortOrder === '' ? autoSortOrder : Number(body.sortOrder);
    if (!Number.isFinite(sortOrder)) fail(400, '排序值格式不正确');
    const result = db.prepare(`INSERT INTO departments (name, company, full_path, evaluation_group_path, sort_order, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(name, company, fullPath, evaluationGroup, sortOrder, booleanValue(body.isActive) ? 1 : 0, timestamp, timestamp);
    const id = Number(result.lastInsertRowid); audit(db, req, '新增部门', 'department', id, { fullPath, evaluationGroupPath: evaluationGroup });
    res.status(201).json({ department: departmentById(db, id) });
  });
  router.put('/departments/:id', (req, res) => {
    const id = requiredId(req.params.id); const body = bodyObject(req);
    const old = db.prepare('SELECT * FROM departments WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!old) fail(404, '部门不存在');
    const fullPath = body.fullPath == null ? String(old.full_path) : text(body.fullPath, '部门全路径', { required: true, max: 500 });
    const evaluationGroup = body.evaluationGroupPath == null ? String(old.evaluation_group_path || fullPath) :
      body.evaluationGroupPath === '' ? fullPath : text(body.evaluationGroupPath, '互评组路径', { required: true, max: 500 });
    if (db.prepare('SELECT id FROM departments WHERE full_path = ? AND id != ?').get(fullPath, id)) fail(409, '部门全路径已存在');
    const sortOrder = body.sortOrder == null ? Number(old.sort_order) : Number(body.sortOrder);
    if (!Number.isFinite(sortOrder)) fail(400, '排序值格式不正确');
    db.prepare(`UPDATE departments SET name = ?, company = ?, full_path = ?, evaluation_group_path = ?, sort_order = ?, is_active = ?, updated_at = ? WHERE id = ?`)
      .run(body.name == null ? String(old.name) : text(body.name, '部门名称', { required: true, max: 100 }),
        body.company == null ? String(old.company) : text(body.company, '公司名称', { required: true, max: 100 }), fullPath, evaluationGroup, sortOrder,
        body.isActive == null ? Number(old.is_active) : booleanValue(body.isActive) ? 1 : 0, now(), id);
    audit(db, req, '修改部门', 'department', id, { fullPath, evaluationGroupPath: evaluationGroup }); res.json({ department: departmentById(db, id) });
  });
  router.delete('/departments/:id', (req, res) => {
    const id = requiredId(req.params.id);
    const department = db.prepare('SELECT id, name, full_path FROM departments WHERE id = ?').get(id) as { id: number; name: string; full_path: string } | undefined;
    if (!department) fail(404, '部门不存在');
    const userCount = Number((db.prepare('SELECT COUNT(*) AS count FROM users WHERE department_id = ?').get(id) as { count: number }).count);
    if (userCount > 0) fail(409, `该部门下仍有 ${userCount} 名人员（含已停用），请先调整人员所属部门后再删除`);
    const evaluationCount = Number((db.prepare('SELECT COUNT(*) AS count FROM evaluations WHERE target_department_id = ?').get(id) as { count: number }).count);
    if (evaluationCount > 0) fail(409, '该部门存在历史评价记录，无法删除，请改为停用部门');
    db.prepare('DELETE FROM departments WHERE id = ?').run(id);
    audit(db, req, '删除部门', 'department', id, { name: department.name, fullPath: department.full_path });
    res.json({ message: '部门已删除' });
  });

  router.get('/evaluation-items', (_req, res) => {
    const rows = db.prepare('SELECT * FROM evaluation_items ORDER BY sort_order, id').all() as unknown as Array<Record<string, unknown>>;
    res.json({ items: rows.map(itemWithState) });
  });
  router.post('/evaluation-items', (req, res) => {
    const body = bodyObject(req); const item = normalizeEvaluationItem(body);
    if (Number((db.prepare('SELECT COUNT(*) AS count FROM evaluation_items').get() as { count: number }).count) >= 50) fail(409, '评价项库最多维护50项');
    if (db.prepare('SELECT id FROM evaluation_items WHERE code = ?').get(item.code)) fail(409, '评价项编码已存在');
    const active = booleanValue(body.isActive);
    const result = db.prepare(`INSERT INTO evaluation_items (code, title, short_title, prompt, sort_order, anchors_json, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(item.code, item.title, item.shortTitle, item.prompt, item.sortOrder, JSON.stringify(item.anchors), active ? 1 : 0);
    const id = Number(result.lastInsertRowid);
    audit(db, req, '新增评价项', 'evaluation_item', id, { code: item.code, isActive: active });
    res.status(201).json({ item: itemWithState(db.prepare('SELECT * FROM evaluation_items WHERE id = ?').get(id) as Record<string, unknown>) });
  });
  router.put('/evaluation-items/:id', (req, res) => {
    const id = requiredId(req.params.id, '评价项ID'); const body = bodyObject(req);
    const old = db.prepare('SELECT * FROM evaluation_items WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!old) fail(404, '评价项不存在');
    if (body.code != null && body.code !== old.code) fail(409, '评价项编码创建后不可修改');
    const previous = itemWithState(old);
    const item = normalizeEvaluationItem({ ...previous, ...body, id, code: previous.code,
      anchors: body.anchors ?? previous.anchors });
    const active = body.isActive == null ? previous.isActive : booleanValue(body.isActive);
    db.prepare(`UPDATE evaluation_items SET title = ?, short_title = ?, prompt = ?, sort_order = ?, anchors_json = ?, is_active = ? WHERE id = ?`)
      .run(item.title, item.shortTitle, item.prompt, item.sortOrder, JSON.stringify(item.anchors), active ? 1 : 0, id);
    audit(db, req, '修改评价项', 'evaluation_item', id, { code: previous.code, isActive: active });
    res.json({ item: itemWithState(db.prepare('SELECT * FROM evaluation_items WHERE id = ?').get(id) as Record<string, unknown>) });
  });
  router.delete('/evaluation-items/:id', (req, res) => {
    const id = requiredId(req.params.id, '评价项ID');
    const row = db.prepare('SELECT id, code, title FROM evaluation_items WHERE id = ?').get(id) as { id: number; code: string; title: string } | undefined;
    if (!row) fail(404, '评价项不存在');
    db.prepare('DELETE FROM evaluation_items WHERE id = ?').run(id);
    audit(db, req, '删除评价项', 'evaluation_item', id, { code: row.code, title: row.title });
    res.json({ message: '评价项已删除' });
  });

  router.get('/periods', (_req, res) => res.json({ items: allPeriods(db) }));
  router.post('/periods', (req, res) => {
    const body = bodyObject(req); const year = Number(body.year); const quarter = Number(body.quarter);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) fail(400, '年度格式不正确');
    if (![1, 2, 3, 4].includes(quarter)) fail(400, '季度只能为1至4');
    const name = body.name == null || body.name === '' ? `${year}年第${quarter}季度` : text(body.name, '周期名称', { required: true });
    const startAt = text(body.startAt, '开始时间', { required: true }); const endAt = text(body.endAt, '结束时间', { required: true });
    if (!Number.isFinite(Date.parse(startAt)) || !Number.isFinite(Date.parse(endAt)) || Date.parse(endAt) <= Date.parse(startAt)) fail(400, '开始或结束时间不正确');
    const scores = body.scores ? validateScores(body.scores) : JSON.parse((db.prepare("SELECT value FROM settings WHERE key = 'scores'").get() as { value: string }).value) as Record<LevelKey, number>;
    const items = body.items === undefined ? validatePeriodItems(currentItems(db)) : validatePeriodItems(body.items);
    const allowSameDepartment = allowSameDepartmentValue(body.allowSameDepartment);
    const timestamp = now();
    const id = transaction(db, () => {
      ensurePeriodNameAvailable(db, year, quarter, name);
      const result = db.prepare(`INSERT INTO periods
        (name, year, quarter, start_at, end_at, status, allow_same_department, scores_json, items_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`).run(name, year, quarter, startAt, endAt, allowSameDepartment ? 1 : 0, JSON.stringify(scores), JSON.stringify(items), timestamp, timestamp);
      const id = Number(result.lastInsertRowid); savePeriodRoster(db, id, body); return id;
    });
    audit(db, req, '新增周期', 'period', id, { year, quarter, itemCount: items.length, allowSameDepartment });
    res.status(201).json({ period: periodById(db, id), items });
  });
  router.get('/periods/:id/items', (req, res) => {
    const id = requiredId(req.params.id, '周期ID'); res.json({ period: periodById(db, id), items: periodItems(db, id), participants: periodParticipants(db, id) });
  });
  router.put('/periods/:id/items', (req, res) => {
    const id = requiredId(req.params.id, '周期ID'); const period = periodById(db, id);
    if (period.status !== 'draft') fail(409, '只有草稿周期可以修改表单内容');
    const items = validatePeriodItems(bodyObject(req).items);
    db.prepare('UPDATE periods SET items_json = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(items), now(), id);
    audit(db, req, '修改周期表单', 'period', id, { itemCount: items.length });
    res.json({ period: periodById(db, id), items });
  });
  router.put('/periods/:id', (req, res) => {
    const id = requiredId(req.params.id, '周期ID'); const body = bodyObject(req);
    const changes = transaction(db, () => {
      const row = db.prepare('SELECT * FROM periods WHERE id = ?').get(id) as Record<string, unknown> | undefined;
      if (!row) fail(404, '评价周期不存在');
      if (row.status !== 'draft' && body.items !== undefined) fail(409, '周期开启后不能修改评价项及其顺序');
      const before = periodById(db, id);
      const previousParticipantIds = periodParticipants(db, id).map((person) => person.id);
      const year = body.year === undefined ? Number(row.year) : Number(body.year);
      const quarter = body.quarter === undefined ? Number(row.quarter) : Number(body.quarter);
      if (!Number.isInteger(year) || year < 2000 || year > 2100) fail(400, '年度格式不正确');
      if (![1, 2, 3, 4].includes(quarter)) fail(400, '季度只能为1至4');
      const name = body.name === undefined ? String(row.name) : text(body.name, '周期名称', { required: true, max: 200 });
      ensurePeriodNameAvailable(db, year, quarter, name, id);
      const startAt = body.startAt === undefined ? String(row.start_at) : text(body.startAt, '开始时间', { required: true });
      const endAt = body.endAt === undefined ? String(row.end_at) : text(body.endAt, '结束时间', { required: true });
      if (!Number.isFinite(Date.parse(startAt)) || !Number.isFinite(Date.parse(endAt)) || Date.parse(endAt) <= Date.parse(startAt)) fail(400, '开始或结束时间不正确');
      const items = body.items === undefined ? periodItems(db, id) : validatePeriodItems(body.items);
      const allowSameDepartment = allowSameDepartmentValue(body.allowSameDepartment, Boolean(row.allow_same_department));
      db.prepare(`UPDATE periods SET name = ?, year = ?, quarter = ?, start_at = ?, end_at = ?, allow_same_department = ?, items_json = ?, updated_at = ? WHERE id = ?`)
        .run(name, year, quarter, startAt, endAt, allowSameDepartment ? 1 : 0, JSON.stringify(items), now(), id);
      if (body.participantIds !== undefined || body.personnelGroupIds !== undefined) savePeriodRoster(db, id, body);
      if (row.status !== 'draft') validateOpenedRoster(db, id);
      const deletedEvaluationCount = removeExcludedParticipantData(db, id);
      const participantIds = periodParticipants(db, id).map((person) => person.id);
      const changes = { before, after: periodById(db, id), previousParticipantIds, participantIds, deletedEvaluationCount };
      audit(db, req, '修改周期', 'period', id, changes);
      return changes;
    });
    res.json({ period: periodById(db, id), items: periodItems(db, id), deletedEvaluationCount: changes.deletedEvaluationCount });
  });
  router.delete('/periods/:id', (req, res) => {
    const id = requiredId(req.params.id, '周期ID');
    const row = db.prepare('SELECT id, name, year, quarter, status FROM periods WHERE id = ?').get(id) as { id: number; name: string; year: number; quarter: number; status: string } | undefined;
    if (!row) fail(404, '评价周期不存在');
    const counts = db.prepare(`SELECT
        (SELECT COUNT(*) FROM evaluations WHERE period_id = ?) AS evaluations,
        (SELECT COUNT(*) FROM evaluations WHERE period_id = ? AND status = 'submitted') AS submitted,
        (SELECT COUNT(*) FROM reminders WHERE period_id = ?) AS reminders`)
      .get(id, id, id) as { evaluations: number; submitted: number; reminders: number };
    transaction(db, () => {
      db.prepare('DELETE FROM reminders WHERE period_id = ?').run(id);
      db.prepare('DELETE FROM evaluation_scores WHERE evaluation_id IN (SELECT id FROM evaluations WHERE period_id = ?)').run(id);
      db.prepare('DELETE FROM evaluations WHERE period_id = ?').run(id);
      db.prepare('DELETE FROM periods WHERE id = ?').run(id);
      audit(db, req, '删除周期', 'period', id, { name: row.name, year: row.year, quarter: row.quarter, status: row.status,
        evaluationCount: Number(counts.evaluations), submittedCount: Number(counts.submitted), reminderCount: Number(counts.reminders) });
    });
    res.json({ message: '周期已删除', deleted: { id, name: row.name, evaluationCount: Number(counts.evaluations), submittedCount: Number(counts.submitted) } });
  });
  router.post('/periods/:id/open', asyncRoute(async (req, res) => {
    const id = requiredId(String(req.params.id));
    const wecom = req.app.get('wecom') as WecomService | undefined;
    transaction(db, () => {
      const period = periodById(db, id); if (period.status !== 'draft') fail(409, '只有草稿周期可以开启');
      ensurePeriodNameAvailable(db, period.year, period.quarter, period.name, id);
      const items = periodItems(db, id);
      if (items.length < 1 || items.length > 10) fail(409, '开放周期前须配置1至10个评价项');
      freezePeriodRoster(db, id);
      const setting = db.prepare("SELECT value FROM settings WHERE key = 'scores'").get() as { value: string };
      db.prepare("UPDATE periods SET status = 'open', scores_json = ?, result_published_at = NULL, updated_at = ? WHERE id = ?")
        .run(setting.value, now(), id);
      queuePeriodNotices(db, id, Boolean(wecom));
    });
    audit(db, req, '开启周期', 'period', id);
    if (wecom) await dispatchPeriodNotices(db, wecom, id);
    res.json({ period: periodById(db, id), items: periodItems(db, id), notifications: notificationSummary(db, id), notificationsEnabled: wecomNotificationsEnabled(db) });
  }));
  router.get('/periods/:id/notifications', (req, res) => {
    const id = requiredId(req.params.id, '周期ID'); periodById(db, id);
    const rows = db.prepare(`SELECT n.id,n.user_id AS userId,p.name,n.status,n.attempts,n.error,n.sent_at AS sentAt
      FROM wecom_notifications n JOIN period_participants p ON p.period_id=n.period_id AND p.user_id=n.user_id
      WHERE n.period_id=? ORDER BY n.id`).all(id);
    res.json({ summary: notificationSummary(db, id), items: rows, notificationsEnabled: wecomNotificationsEnabled(db) });
  });
  router.post('/periods/:id/notifications/retry', asyncRoute(async (req, res) => {
    const id = requiredId(String(req.params.id), '周期ID'); const period = periodById(db, id);
    if (period.status !== 'open') fail(409, '只能重发开放周期的评价提醒');
    if (!wecomNotificationsEnabled(db)) fail(409, '企业微信通知已关闭，请先在周期管理中开启通知开关');
    const wecom = req.app.get('wecom') as WecomService | undefined;
    if (!wecom) fail(503, '企业微信尚未启用');
    db.prepare(`DELETE FROM wecom_unmatched_mobiles WHERE corp_id=? AND phone IN
      (SELECT u.phone FROM wecom_notifications n JOIN users u ON u.id=n.user_id WHERE n.period_id=? AND n.status IN ('failed','unbound','disabled'))`)
      .run(wecom.config.corpId, id);
    db.prepare("UPDATE wecom_notifications SET status='pending',attempts=0,available_at=?,updated_at=? WHERE period_id=? AND status IN ('failed','unbound','disabled')").run(now(), now(), id);
    await dispatchPeriodNotices(db, wecom, id);
    audit(db, req, '重试周期通知', 'period', id);
    res.json({ notifications: notificationSummary(db, id) });
  }));
  router.post('/periods/:id/close', (req, res) => {
    const id = requiredId(req.params.id); const period = periodById(db, id);
    if (period.status !== 'open') fail(409, '只有开放周期可以关闭');
    db.prepare("UPDATE periods SET status = 'closed', updated_at = ? WHERE id = ?").run(now(), id);
    audit(db, req, '关闭周期', 'period', id); res.json({ period: periodById(db, id) });
  });
  router.post('/periods/:id/publish-result', (req, res) => {
    const id = requiredId(req.params.id); const body = bodyObject(req); const period = periodById(db, id);
    if (period.status !== 'closed') fail(409, '仅关闭的周期可以发布或取消发布结果');
    if (typeof body.publish !== 'boolean') fail(400, 'publish必须是布尔值');
    db.prepare('UPDATE periods SET result_published_at = ?, updated_at = ? WHERE id = ?').run(body.publish ? now() : null, now(), id);
    audit(db, req, body.publish ? '发布结果' : '取消发布结果', 'period', id); res.json({ period: periodById(db, id) });
  });

  router.get('/settings/notifications', (req, res) => {
    res.json({ wecomNotificationsEnabled: wecomNotificationsEnabled(db), wecomConfigured: Boolean(req.app.get('wecom')) });
  });
  router.put('/settings/notifications', (req, res) => {
    const enabled = bodyObject(req).wecomNotificationsEnabled;
    if (typeof enabled !== 'boolean') fail(400, '企业微信通知开关必须为布尔值');
    const cancelled = transaction(db, () => {
      const count = saveWecomNotificationsEnabled(db, enabled);
      audit(db, req, '设置企业微信通知开关', 'settings', 'wecom_notifications_enabled', { enabled, cancelled: count }); return count;
    });
    res.json({ wecomNotificationsEnabled: enabled, wecomConfigured: Boolean(req.app.get('wecom')), cancelled });
  });
  router.get('/settings/scores', (_req, res) => {
    const setting = db.prepare("SELECT value FROM settings WHERE key = 'scores'").get() as { value: string } | undefined;
    res.json({ scores: setting ? JSON.parse(setting.value) : defaultScores(), items: currentItems(db) });
  });
  router.put('/settings/scores', (req, res) => {
    const scores = validateScores(bodyObject(req).scores); const value = JSON.stringify(scores);
    db.prepare("INSERT INTO settings (key, value) VALUES ('scores', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(value);
    audit(db, req, '修改评分配置', 'settings', 'scores', scores); res.json({ scores, items: currentItems(db) });
  });

  router.get('/progress', (req, res) => {
    const period = selectedPeriod(db, req); const view = String(req.query.view ?? 'people');
    if (view !== 'people' && view !== 'departments') fail(400, 'view只能是people或departments');
    const search = String(req.query.search ?? '').trim().toLowerCase(); const company = String(req.query.company ?? '');
    const requestedStatus = String(req.query.status ?? '');
    const status = requestedStatus === 'completed' ? 'submitted' : requestedStatus === 'in_progress' ? 'draft' : requestedStatus;
    let rows: Array<Record<string, unknown>> = [];
    if (view === 'people') {
      const users = db.prepare(`SELECT p.user_id AS id,p.*,'evaluator' AS role FROM period_participants p WHERE p.period_id=? ORDER BY p.user_id`)
        .all(period.id) as unknown as Array<Record<string, unknown>>;
      const reminderRows = db.prepare(`SELECT user_id, COUNT(*) AS remind_count, MAX(created_at) AS last_reminded_at
        FROM reminders WHERE period_id = ? GROUP BY user_id`).all(period.id) as unknown as Array<{ user_id: number; remind_count: number; last_reminded_at: string }>;
      const reminderMap = new Map(reminderRows.map((row) => [Number(row.user_id), row]));
      rows = users.map((row) => {
        const user = toUser(row); const progress = progressForUser(db, period.id, user.id);
        const reminder = reminderMap.get(user.id);
        return { user, userId: user.id, id: user.id, name: user.name, phone: user.phone, company: user.company ?? '',
          departmentName: user.departmentName, departmentPath: user.departmentPath, ...progress,
          completionRate: progress.total ? rounded(progress.submitted / progress.total * 100) : 0,
          remindCount: reminder ? Number(reminder.remind_count) : 0, lastRemindedAt: reminder?.last_reminded_at ?? null };
      });
      if (company) rows = rows.filter((row) => (row.user as { company: string | null }).company === company);
      if (search) rows = rows.filter((row) => { const user = row.user as { name: string; phone: string; departmentPath: string | null }; return `${user.name}${user.phone}${user.departmentPath ?? ''}`.toLowerCase().includes(search); });
    } else {
      const groups = listEvaluationGroups(db, period.id);
      const users = periodParticipants(db, period.id);
      rows = groups.map((group) => {
        const eligible = users.filter((user) => period.allowSameDepartment || user.groupPath !== group.key);
        const evaluations = db.prepare('SELECT evaluator_id, target_user_id, status FROM evaluations WHERE period_id = ? AND target_group_path = ?')
          .all(period.id, group.key) as unknown as Array<{ evaluator_id: number; target_user_id: number; status: string }>;
        const eligibleIds = new Set(eligible.map((user) => user.id));
        const relevant = evaluations.filter((evaluation) => eligibleIds.has(Number(evaluation.evaluator_id)) && Number(evaluation.evaluator_id) !== Number(evaluation.target_user_id));
        const submitted = relevant.filter((evaluation) => evaluation.status === 'submitted').length;
        const draft = relevant.filter((evaluation) => evaluation.status === 'draft').length;
        const expected = group.leaders.reduce((sum, leader) => sum + eligible.filter((user) => user.id !== leader.id).length, 0);
        const notStarted = Math.max(0, expected - relevant.length);
        const department = groupAsDepartment(group);
        return { group, department, groupPath: group.key, groupName: group.name, id: group.key, name: group.name,
          company: group.company, fullPath: group.fullPath, departmentPath: group.fullPath, submitted, draft, notStarted, total: expected,
          completionRate: expected ? rounded(submitted / expected * 100) : 0,
          status: submitted === expected && expected > 0 ? 'submitted' : submitted + draft > 0 ? 'draft' : 'not_started' };
      });
      if (company) rows = rows.filter((row) => row.company === company);
      if (search) rows = rows.filter((row) => { const group = row.group as { fullPath: string; leaders: Array<{ name: string }> }; return `${group.fullPath}${group.leaders.map((leader) => leader.name).join('')}`.toLowerCase().includes(search); });
    }
    if (['submitted', 'draft', 'not_started'].includes(status)) rows = rows.filter((row) => row.status === status);
    const { page, pageSize, offset } = pageParams(req.query);
    res.json({ items: rows.slice(offset, offset + pageSize), total: rows.length, page, pageSize, period });
  });

  router.get('/progress/users/:userId', (req, res) => {
    const userId = requiredId(req.params.userId, '人员ID'); const period = selectedPeriod(db, req);
    participantPerson(db, period.id, userId);
    const user = userById(db, userId); if (!user || user.role !== 'evaluator') fail(404, '评价人不存在');
    res.json({ user, items: tasksForUser(db, period.id, userId), period });
  });

  router.post('/progress/users/:userId/remind', asyncRoute(async (req, res) => {
    const userId = requiredId(String(req.params.userId), '人员ID'); const period = selectedPeriod(db, req);
    participantPerson(db, period.id, userId);
    const user = userById(db, userId); if (!user || user.role !== 'evaluator') fail(404, '评价人不存在');
    const row = db.prepare('SELECT is_active FROM users WHERE id = ?').get(userId) as { is_active: number } | undefined;
    if (!row || !row.is_active) fail(409, '该评价人已停用，无法催办');
    if (period.status !== 'open') fail(409, '仅进行中的周期可以催办');
    const progress = progressForUser(db, period.id, userId);
    const remaining = progress.total - progress.submitted;
    if (remaining <= 0) fail(409, progress.total === 0 ? '该评价人本周期没有待完成的评价任务' : '该评价人已完成全部评价，无需催办');
    const timestamp = now();
    const reminderId = transaction(db, () => {
      db.prepare('UPDATE reminders SET read_at = ? WHERE period_id = ? AND user_id = ? AND read_at IS NULL').run(timestamp, period.id, userId);
      const result = db.prepare(`INSERT INTO reminders (period_id, user_id, created_by, message, remaining_count, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`).run(period.id, userId, req.user?.id ?? null, '', remaining, timestamp);
      audit(db, req, '催办评价', 'user', userId, { periodId: period.id, periodName: period.name, remaining });
      return Number(result.lastInsertRowid);
    });
    const wecom = req.app.get('wecom') as WecomService | undefined;
    let delivery: { status: 'disabled' | 'unbound' | 'sent' | 'failed'; message: string } = { status: 'disabled', message: wecomNotificationsEnabled(db) ? '站内催办已发送' : '站内催办已发送；企业微信通知开关已关闭' };
    if (wecom && wecomNotificationsEnabled(db)) {
      try {
        const recipient = await resolveWecomAccount(db, wecom, userId);
        if (!wecomNotificationsEnabled(db)) delivery = { status: 'disabled', message: '站内催办已发送；企业微信通知开关已关闭' };
        else if (!recipient) delivery = { status: 'unbound', message: '站内催办已发送；未匹配到企业微信成员账号，请检查手机号或手动设置成员账号' };
        else {
          await wecom.sendReminder(recipient, period, remaining);
          delivery = { status: 'sent', message: '站内催办和企业微信通知已发送' };
        }
      } catch (error) { delivery = { status: 'failed', message: `站内催办已发送；${error instanceof HttpError ? error.message : '企业微信通知发送失败，请稍后重试'}` }; }
      audit(db, req, '企业微信催办投递', 'user', userId, { periodId: period.id, status: delivery.status, message: delivery.message });
    }
    res.status(201).json({ reminder: { id: reminderId, userId, periodId: period.id, periodName: period.name, remaining, endAt: period.endAt, createdAt: timestamp }, wecom: delivery });
  }));

  router.post('/evaluations/:id/return', (req, res) => {
    const id = requiredId(req.params.id); const reason = text(bodyObject(req).reason, '退回原因', { required: true, max: 1000 });
    const row = db.prepare(`SELECT e.status, p.status AS period_status FROM evaluations e
      JOIN periods p ON p.id = e.period_id WHERE e.id = ?`).get(id) as { status: string; period_status: string } | undefined;
    if (!row) fail(404, '评价表不存在');
    if (row.status !== 'submitted') fail(409, '只有已提交评价表可以退回');
    if (row.period_status !== 'open') fail(409, '仅开放周期的评价表可以退回');
    db.prepare("UPDATE evaluations SET status = 'draft', submitted_at = NULL, return_reason = ?, updated_at = ? WHERE id = ?").run(reason, now(), id);
    audit(db, req, '退回评价表', 'evaluation', id, { reason }); res.json({ evaluation: getEvaluation(db, id) });
  });

  router.get('/person-results', (req, res) => {
    const period = selectedPeriod(db, req);
    const conditions = ["e.period_id = ?", "e.status = 'submitted'", 'e.target_user_id IS NOT NULL'];
    const values: Array<string | number> = [period.id];
    if (req.query.company) { conditions.push('e.target_company = ?'); values.push(String(req.query.company)); }
    const groupPath = requestedGroupPath(db, req.query);
    if (groupPath) { conditions.push('e.target_group_path = ?'); values.push(groupPath); }
    if (req.query.target) {
      conditions.push('(tu.name LIKE ? OR tu.phone LIKE ?)');
      const search = `%${String(req.query.target).trim()}%`; values.push(search, search);
    }
    const rows = db.prepare(`SELECT DISTINCT e.target_user_id FROM evaluations e
      JOIN users tu ON tu.id = e.target_user_id WHERE ${conditions.join(' AND ')} ORDER BY e.target_user_id`)
      .all(...values) as unknown as Array<{ target_user_id: number }>;
    res.json({ period, items: rows.map((row) => personSummary(db, period, Number(row.target_user_id))) });
  });
  router.get('/person-results/:userId', (req, res) => {
    const period = selectedPeriod(db, req); const userId = requiredId(req.params.userId, '人员ID');
    const summary = personSummary(db, period, userId);
    const ids = db.prepare(`SELECT id FROM evaluations WHERE period_id = ? AND target_user_id = ? AND status = 'submitted'
      ORDER BY evaluator_id, submitted_at, id`).all(period.id, userId) as unknown as Array<{ id: number }>;
    res.json({ period, ...summary, evaluations: ids.map((row) => getEvaluation(db, Number(row.id))) });
  });

  router.get('/results', (req, res) => {
    const period = selectedPeriod(db, req); res.json({ period, items: summaryRows(db, period, req.query) });
  });
  router.get('/results/group', (req, res) => {
    const period = selectedPeriod(db, req); const groupPath = requestedGroupPath(db, req.query);
    if (!groupPath) fail(400, '请提供互评组路径');
    const group = evaluationGroupByPath(db, groupPath, period.id);
    const items = detailIds(db, period.id, req.query, groupPath).map((id) => getEvaluation(db, id));
    res.json({ period, group, department: groupAsDepartment(group), items });
  });
  router.get('/results/departments/:departmentId', (req, res) => {
    const departmentId = requiredId(req.params.departmentId, '部门ID'); const period = selectedPeriod(db, req);
    const department = departmentById(db, departmentId); const group = evaluationGroupByPath(db, department.evaluationGroupPath, period.id);
    const items = detailIds(db, period.id, req.query, department.evaluationGroupPath).map((id) => getEvaluation(db, id));
    res.json({ period, group, department: groupAsDepartment(group), actualDepartment: department, items });
  });

  router.get('/results/export', asyncRoute(async (req, res) => {
    const period = selectedPeriod(db, req);
    const { workbook, evaluationCount } = buildResultsWorkbook(db, period);
    audit(db, req, '导出Excel', 'period', period.id, { count: evaluationCount });
    const buffer = await workbook.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="evaluation-${period.year}-Q${period.quarter}.xlsx"; filename*=UTF-8''${encodeURIComponent(`${period.name}评价结果.xlsx`)}`);
    res.send(Buffer.from(buffer));
  }));

  router.get('/audit-logs', (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1); const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize) || 20));
    const conditions = ['1 = 1']; const values: Array<string | number> = [];
    if (req.query.action) { conditions.push('a.action LIKE ?'); values.push(`%${String(req.query.action)}%`); }
    if (req.query.actor) { conditions.push('(u.name LIKE ? OR u.phone LIKE ?)'); const search = `%${String(req.query.actor)}%`; values.push(search, search); }
    const total = Number((db.prepare(`SELECT COUNT(*) AS count FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id WHERE ${conditions.join(' AND ')}`).get(...values) as { count: number }).count);
    const rows = db.prepare(`SELECT a.*, u.name AS actor_name, u.phone AS actor_phone FROM audit_logs a
      LEFT JOIN users u ON u.id = a.actor_user_id WHERE ${conditions.join(' AND ')} ORDER BY a.id DESC LIMIT ? OFFSET ?`)
      .all(...values, pageSize, (page - 1) * pageSize) as unknown as Array<Record<string, unknown>>;
    res.json({ items: rows.map((row) => ({ id: Number(row.id), actorUserId: row.actor_user_id == null ? null : Number(row.actor_user_id),
      actorName: row.actor_name == null ? null : String(row.actor_name), actorPhone: row.actor_phone == null ? null : String(row.actor_phone),
      action: String(row.action), entityType: String(row.entity_type), entityId: String(row.entity_id), metadata: JSON.parse(String(row.metadata_json)),
      ip: String(row.ip), createdAt: String(row.created_at) })), total, page, pageSize });
  });

  return router;
}

