import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { LEVELS, meaningfulLength } from '@cadre/shared';
import type { EvaluationPayload, EvaluationPerson, EvaluationTask, EvaluationView, LevelKey, MyDepartmentResult, Period, ScoreInput, WorksheetData, WorksheetRow, WorksheetSubmitResponse, WorksheetSubmitResult } from '@cadre/shared';
import { requireAuth, requireEvaluator } from '../auth.js';
import { evaluationGroupByPath, evaluationPersonById, groupAsDepartment, groupPathForUser, periodById, periodItems, rounded, tasksForUser, toPeriod } from '../domain.js';
import { transaction } from '../db.js';
import { bodyObject, fail, HttpError, now, requiredId, text } from '../http.js';
import { participantPerson } from '../participants.js';

const levelKeys = new Set<string>(LEVELS.map((level) => level.key));

export function getEvaluation(db: DatabaseSync, id: number): EvaluationView {
  const row = db.prepare(`SELECT e.*, u.name AS evaluator_name FROM evaluations e
    JOIN users u ON u.id = e.evaluator_id WHERE e.id = ?`).get(id) as Record<string, unknown> | undefined;
  if (!row) fail(404, '评价表不存在');
  const periodId = Number(row.period_id);
  const period = periodById(db, periodId);
  const items = periodItems(db, periodId);
  const targetGroupPath = String(row.target_group_path);
  let person: EvaluationPerson;
  if (row.target_user_id == null) {
    person = { id: 0, name: '历史部门评价', position: '', departmentId: Number(row.target_department_id),
      departmentName: String(row.target_name), departmentPath: String(row.target_path), company: String(row.target_company),
      groupPath: targetGroupPath, groupName: targetGroupPath.split('/').at(-1) ?? targetGroupPath };
  } else {
    const current = evaluationPersonById(db, Number(row.target_user_id), false, periodId);
    person = { ...current, departmentId: Number(row.target_department_id), departmentName: String(row.target_name),
      departmentPath: String(row.target_path), company: String(row.target_company), groupPath: targetGroupPath,
      groupName: targetGroupPath.split('/').at(-1) ?? targetGroupPath };
  }
  const scoreRows = db.prepare('SELECT * FROM evaluation_scores WHERE evaluation_id = ?').all(id) as unknown as Array<Record<string, unknown>>;
  const scoreMap = new Map(scoreRows.map((score) => [String(score.item_code), score]));
  const scores = items.map((item) => {
    const score = scoreMap.get(item.code);
    const level = score?.level == null ? null : String(score.level) as LevelKey;
    return { itemCode: item.code, level, comment: score ? String(score.comment) : '', title: item.title,
      shortTitle: item.shortTitle, prompt: item.prompt, anchors: item.anchors,
      score: level == null ? null : period.scores[level] };
  });
  return {
    id, periodId, targetUserId: Number(row.target_user_id ?? 0), evaluatorName: String(row.evaluator_name), person,
    group: evaluationGroupByPath(db, targetGroupPath, periodId), period, status: row.status as EvaluationView['status'], scores,
    reason: String(row.reason), positive: String(row.positive), improvement: String(row.improvement), suggestion: String(row.suggestion),
    totalScore: rounded(scores.reduce((sum, score) => sum + (score.score ?? 0), 0)),
    submittedAt: row.submitted_at == null ? null : String(row.submitted_at), updatedAt: String(row.updated_at),
    returnReason: row.return_reason == null ? null : String(row.return_reason),
  };
}

function payload(reqBody: unknown): EvaluationPayload {
  if (!reqBody || typeof reqBody !== 'object' || Array.isArray(reqBody)) fail(400, '请求内容格式不正确');
  const body = reqBody as Record<string, unknown>;
  const periodId = requiredId(String(body.periodId ?? ''), '周期ID');
  const targetUserId = requiredId(String(body.targetUserId ?? ''), '被评价人ID');
  if (!Array.isArray(body.scores)) fail(400, '评分项目格式不正确', { scores: '评分项目格式不正确' });
  const scores: ScoreInput[] = body.scores.map((entry) => {
    if (!entry || typeof entry !== 'object') fail(400, '评分项目格式不正确');
    const value = entry as Record<string, unknown>;
    const itemCode = text(value.itemCode, '项目编码', { required: true });
    let level: LevelKey | null = null;
    if (value.level != null && value.level !== '') {
      if (typeof value.level !== 'string' || !levelKeys.has(value.level)) fail(400, '评分等级不正确');
      level = value.level as LevelKey;
    }
    return { itemCode, level, comment: text(value.comment, '具体事项说明', { max: 5000 }) };
  });
  if (scores.length > 10) fail(400, '评分项目过多');
  return { periodId, targetUserId, scores, reason: text(body.reason, '历史评价理由', { max: 10000 }),
    positive: text(body.positive, '值得肯定的协同表现', { max: 10000 }),
    improvement: text(body.improvement, '需要改进的问题', { max: 10000 }), suggestion: text(body.suggestion, '建议', { max: 10000 }) };
}

/** 一次性返回某评价人在某周期下的全部被评人及其当前评分/说明，用于整表评价页面。 */
export function buildWorksheet(db: DatabaseSync, periodId: number, evaluatorId: number): WorksheetData {
  const period = periodById(db, periodId);
  if (period.status === 'draft') fail(404, '该评价周期尚未开放');
  const items = periodItems(db, periodId);
  const tasks = tasksForUser(db, periodId, evaluatorId);
  const evaluationRows = db.prepare(`SELECT id, target_user_id, status, positive, improvement, suggestion, return_reason, submitted_at, updated_at
    FROM evaluations WHERE period_id = ? AND evaluator_id = ? AND target_user_id IS NOT NULL`)
    .all(periodId, evaluatorId) as unknown as Array<Record<string, unknown>>;
  const evaluationByTarget = new Map(evaluationRows.map((row) => [Number(row.target_user_id), row]));
  const scoreRows = db.prepare(`SELECT s.evaluation_id, s.item_code, s.level, s.comment
    FROM evaluation_scores s JOIN evaluations e ON e.id = s.evaluation_id
    WHERE e.period_id = ? AND e.evaluator_id = ? AND e.target_user_id IS NOT NULL`)
    .all(periodId, evaluatorId) as unknown as Array<Record<string, unknown>>;
  const scoresByEvaluation = new Map<number, Map<string, Record<string, unknown>>>();
  for (const row of scoreRows) {
    const evaluationId = Number(row.evaluation_id);
    const map = scoresByEvaluation.get(evaluationId) ?? new Map<string, Record<string, unknown>>();
    map.set(String(row.item_code), row);
    scoresByEvaluation.set(evaluationId, map);
  }
  const rows: WorksheetRow[] = tasks.map((task) => {
    const evaluation = evaluationByTarget.get(task.targetUserId);
    const evaluationId = evaluation ? Number(evaluation.id) : null;
    const scoreMap = evaluationId == null ? undefined : scoresByEvaluation.get(evaluationId);
    const scores: ScoreInput[] = items.map((item) => {
      const score = scoreMap?.get(item.code);
      return {
        itemCode: item.code,
        level: score?.level == null ? null : String(score.level) as LevelKey,
        comment: score ? String(score.comment) : '',
      };
    });
    return {
      ...task,
      evaluationId,
      status: evaluation ? String(evaluation.status) as EvaluationTask['status'] : 'not_started',
      updatedAt: evaluation ? String(evaluation.updated_at) : null,
      scores,
      positive: evaluation ? String(evaluation.positive) : '',
      improvement: evaluation ? String(evaluation.improvement) : '',
      suggestion: evaluation ? String(evaluation.suggestion) : '',
      returnReason: evaluation?.return_reason == null ? null : String(evaluation.return_reason),
      submittedAt: evaluation?.submitted_at == null ? null : String(evaluation.submitted_at),
    };
  });
  return { period, items, rows };
}

function parseRowPayload(entry: unknown, periodId: number): EvaluationPayload {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail(400, '评价内容格式不正确');
  return payload({ ...(entry as Record<string, unknown>), periodId });
}

/** 保存一份草稿（新建或整体覆盖），单条草稿与整表评价共用；调用方需自行包裹事务。 */
function saveDraft(db: DatabaseSync, evaluatorId: number, input: EvaluationPayload): number {
  const period = periodById(db, input.periodId);
  if (period.status !== 'open') fail(409, '当前周期未开放，不能保存草稿');
  if (input.targetUserId === evaluatorId) fail(403, '不能评价本人');
  const target = evaluationPersonById(db, input.targetUserId, false, input.periodId);
  const evaluatorGroup = groupPathForUser(db, evaluatorId, input.periodId);
  if (!period.allowSameDepartment && target.groupPath === evaluatorGroup) fail(403, '同一互评组内人员不互评');
  const items = periodItems(db, input.periodId);
  const itemMap = new Map(items.map((item) => [item.code, item]));
  const inputMap = new Map<string, ScoreInput>();
  for (const score of input.scores) {
    if (!itemMap.has(score.itemCode)) fail(400, '评分项目不属于该周期');
    if (inputMap.has(score.itemCode)) fail(400, '评分项目不能重复');
    inputMap.set(score.itemCode, score);
  }
  const timestamp = now();
  const existing = db.prepare('SELECT id, status FROM evaluations WHERE period_id = ? AND evaluator_id = ? AND target_user_id = ?')
    .get(input.periodId, evaluatorId, input.targetUserId) as { id: number; status: string } | undefined;
  if (existing?.status === 'submitted') fail(409, '该评价表已提交并锁定');
  let evaluationId: number;
  if (existing) {
    evaluationId = Number(existing.id);
    db.prepare('UPDATE evaluations SET reason = ?, positive = ?, improvement = ?, suggestion = ?, updated_at = ? WHERE id = ?')
      .run(input.reason, input.positive, input.improvement, input.suggestion, timestamp, evaluationId);
    db.prepare('DELETE FROM evaluation_scores WHERE evaluation_id = ?').run(evaluationId);
  } else {
    const result = db.prepare(`INSERT INTO evaluations
      (period_id, evaluator_id, target_department_id, target_user_id, target_group_path, target_name, target_path, target_company,
       status, reason, positive, improvement, suggestion, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`)
      .run(input.periodId, evaluatorId, target.departmentId, target.id, target.groupPath, target.departmentName,
        target.departmentPath, target.company, input.reason, input.positive, input.improvement, input.suggestion, timestamp, timestamp);
    evaluationId = Number(result.lastInsertRowid);
  }
  const insert = db.prepare(`INSERT INTO evaluation_scores
    (evaluation_id, item_code, level, score, comment, item_title, item_short_title, item_prompt, anchors_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const item of items) {
    const score = inputMap.get(item.code); const level = score?.level ?? null;
    insert.run(evaluationId, item.code, level, level ? period.scores[level] : null, score?.comment ?? '',
      item.title, item.shortTitle, item.prompt, JSON.stringify(item.anchors));
  }
  return evaluationId;
}

/** 提交一份已保存的草稿；完整性、必填说明与权限校验与单条评价表提交完全一致。 */
function submitRecord(db: DatabaseSync, evaluatorId: number, id: number): void {
  transaction(db, () => {
    const row = db.prepare('SELECT * FROM evaluations WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) fail(404, '评价表不存在');
    if (Number(row.evaluator_id) !== evaluatorId) fail(403, '只能提交本人填写的评价表');
    if (row.status === 'submitted') fail(409, '该评价表已提交，请勿重复提交');
    const period = periodById(db, Number(row.period_id));
    if (period.status !== 'open') fail(409, '当前周期已关闭或未开放');
    if (row.target_user_id == null) fail(409, '历史评价未关联被评价人，不能提交');
    const target = evaluationPersonById(db, Number(row.target_user_id), false, period.id);
    if (target.id === evaluatorId) fail(403, '不能评价本人');
    if (!period.allowSameDepartment && target.groupPath === groupPathForUser(db, evaluatorId, period.id)) fail(403, '同一互评组内人员不互评');
    const scores = db.prepare('SELECT item_code, level, comment FROM evaluation_scores WHERE evaluation_id = ?').all(id) as unknown as Array<{ item_code: string; level: string | null; comment: string }>;
    const items = periodItems(db, period.id); const scoreMap = new Map(scores.map((score) => [score.item_code, score]));
    const missing = items.filter((item) => {
      const level = scoreMap.get(item.code)?.level;
      return !level || !levelKeys.has(level);
    });
    if (missing.length) fail(400, '请完成全部评价项目后再提交', { scores: `尚有${missing.length}项未评价` });
    const missingDetails = items.filter((item) => {
      const score = scoreMap.get(item.code);
      return (score?.level === 'excellent' || score?.level === 'poor') && meaningfulLength(String(score.comment ?? '')) < 10;
    });
    if (missingDetails.length) fail(400, '选择优秀或较差的项目，具体事项说明不少于10字', {
      scores: `${missingDetails.map((item) => item.shortTitle).join('、')}的具体事项说明不少于10字`,
    });
    const timestamp = now();
    db.prepare("UPDATE evaluations SET status = 'submitted', submitted_at = ?, return_reason = NULL, updated_at = ? WHERE id = ? AND status = 'draft'")
      .run(timestamp, timestamp, id);
  });
}

function aggregateResult(db: DatabaseSync, period: Period, scope: 'department' | 'person', groupPath: string, person?: EvaluationPerson) {
  const column = scope === 'person' ? 'e.target_user_id' : 'e.target_group_path';
  const value = scope === 'person' ? person!.id : groupPath;
  const totals = db.prepare(`SELECT COUNT(*) AS count, AVG(total) AS average_total FROM (
      SELECT e.id, SUM(s.score) AS total FROM evaluations e JOIN evaluation_scores s ON s.evaluation_id = e.id
      WHERE e.period_id = ? AND ${column} = ? AND e.status = 'submitted' GROUP BY e.id)`)
    .get(period.id, value) as { count: number; average_total: number | null };
  const averages = db.prepare(`SELECT s.item_code, AVG(s.score) AS average FROM evaluations e
      JOIN evaluation_scores s ON s.evaluation_id = e.id
      WHERE e.period_id = ? AND ${column} = ? AND e.status = 'submitted' GROUP BY s.item_code`)
    .all(period.id, value) as unknown as Array<{ item_code: string; average: number }>;
  const averageMap = new Map(averages.map((item) => [item.item_code, item.average]));
  const commentMap = new Map<string, string[]>();
  if (scope === 'person') {
    const comments = db.prepare(`SELECT s.item_code, s.comment FROM evaluations e JOIN evaluation_scores s ON s.evaluation_id = e.id
        WHERE e.period_id = ? AND e.target_user_id = ? AND e.status = 'submitted' AND TRIM(s.comment) != '' ORDER BY e.id, s.id`)
      .all(period.id, value) as unknown as Array<{ item_code: string; comment: string }>;
    for (const row of comments) {
      const text = row.comment.trim();
      const list = commentMap.get(row.item_code) ?? [];
      if (text && !list.includes(text)) list.push(text);
      commentMap.set(row.item_code, list);
    }
  }
  const snapshotItems = periodItems(db, period.id);
  const group = evaluationGroupByPath(db, groupPath, period.id);
  const result: MyDepartmentResult & { count: number; department: ReturnType<typeof groupAsDepartment> } = {
    period, scope, group, ...(person ? { person } : {}), department: groupAsDepartment(group),
    evaluationCount: Number(totals.count), count: Number(totals.count),
    averageTotal: rounded(Number(totals.average_total ?? 0)), maxTotal: period.scores.excellent * snapshotItems.length,
    items: snapshotItems.map((item) => ({ itemCode: item.code, title: item.title, shortTitle: item.shortTitle,
      average: rounded(Number(averageMap.get(item.code) ?? 0)), maxScore: period.scores.excellent,
      ...(scope === 'person' ? { comments: commentMap.get(item.code) ?? [] } : {}) })),
  };
  return result;
}

export function createEvaluationRouter(db: DatabaseSync) {
  const router = Router();

  router.get('/periods', requireAuth, (req, res) => {
    if (req.user!.role === 'visitor') fail(403, '当前账号尚未加入干部人员名单');
    const scope = req.user!.role === 'admin' ? '' : 'AND EXISTS(SELECT 1 FROM period_participants p WHERE p.period_id=periods.id AND p.user_id=?)';
    const args = req.user!.role === 'admin' ? [] : [req.user!.id];
    const open = db.prepare(`SELECT * FROM periods WHERE status = 'open' ${scope} ORDER BY end_at ASC, id DESC`).all(...args) as unknown as Array<Record<string, unknown>>;
    const closed = db.prepare(`SELECT * FROM periods WHERE status = 'closed' ${scope} ORDER BY end_at DESC, id DESC`).all(...args) as unknown as Array<Record<string, unknown>>;
    const items = [...open, ...closed].map(toPeriod);
    res.json({ items, periods: items });
  });

  router.get('/periods/current', requireAuth, (req, res) => {
    if (req.user!.role === 'visitor') fail(403, '当前账号尚未加入干部人员名单');
    const scope = req.user!.role === 'admin' ? '' : 'AND EXISTS(SELECT 1 FROM period_participants p WHERE p.period_id=periods.id AND p.user_id=?)';
    const row = db.prepare(`SELECT * FROM periods WHERE status IN ('open', 'closed')
      ${scope}
      ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END,
        CASE WHEN status = 'open' THEN end_at ELSE NULL END ASC,
        CASE WHEN status = 'closed' THEN end_at ELSE NULL END DESC, id DESC LIMIT 1`).get(...(req.user!.role === 'admin' ? [] : [req.user!.id])) as Record<string, unknown> | undefined;
    if (!row) fail(404, '当前没有可查看的评价周期');
    const period = periodById(db, Number(row.id));
    res.json({ period, items: periodItems(db, period.id) });
  });

  router.get('/evaluation-tasks', requireEvaluator, (req, res) => {
    let periodId: number;
    if (req.query.periodId) periodId = requiredId(String(req.query.periodId), '周期ID');
    else {
      const current = db.prepare("SELECT id FROM periods WHERE status = 'open' AND EXISTS(SELECT 1 FROM period_participants p WHERE p.period_id=periods.id AND p.user_id=?) ORDER BY end_at ASC,id DESC LIMIT 1").get(req.user!.id) as { id: number } | undefined;
      if (!current) fail(404, '当前没有开放的评价周期');
      periodId = Number(current.id);
    }
    const period = periodById(db, periodId);
    if (period.status === 'draft') fail(404, '该评价周期尚未开放');
    let tasks = tasksForUser(db, periodId, req.user!.id);
    const company = String(req.query.company ?? '').trim();
    const search = String(req.query.search ?? '').trim().toLowerCase();
    const status = String(req.query.status ?? '').trim();
    if (company) tasks = tasks.filter((task) => task.person.company === company);
    if (search) tasks = tasks.filter((task) => `${task.person.name}${task.person.position}${task.person.departmentPath}${task.group.fullPath}`.toLowerCase().includes(search));
    if (['not_started', 'draft', 'submitted'].includes(status)) tasks = tasks.filter((task) => task.status === status);
    const all = tasksForUser(db, periodId, req.user!.id);
    res.json({ period, items: tasks, tasks, evaluationItems: periodItems(db, periodId), summary: {
      total: all.length, submitted: all.filter((task) => task.status === 'submitted').length,
      draft: all.filter((task) => task.status === 'draft').length,
      notStarted: all.filter((task) => task.status === 'not_started').length,
    } });
  });

  router.get('/evaluations/worksheet', requireEvaluator, (req, res) => {
    const periodId = requiredId(String(req.query.periodId ?? ''), '周期ID');
    res.json(buildWorksheet(db, periodId, req.user!.id));
  });

  // 整表保存：一次请求保存多行草稿，任何一行校验失败都会整体回滚。
  router.put('/evaluations/worksheet', requireEvaluator, (req, res) => {
    const body = bodyObject(req);
    const periodId = requiredId(String(body.periodId ?? ''), '周期ID');
    if (!Array.isArray(body.rows)) fail(400, '评价内容格式不正确');
    if (body.rows.length === 0) fail(400, '没有需要保存的评价内容');
    if (body.rows.length > 100) fail(400, '一次保存的评价行数过多');
    const period = periodById(db, periodId);
    if (period.status !== 'open') fail(409, '当前周期未开放，不能保存草稿');
    const allowed = new Set(tasksForUser(db, periodId, req.user!.id).map((task) => task.targetUserId));
    const inputs = body.rows.map((entry) => parseRowPayload(entry, periodId));
    const seen = new Set<number>();
    for (const input of inputs) {
      if (seen.has(input.targetUserId)) fail(400, '评价人员不能重复');
      seen.add(input.targetUserId);
      if (!allowed.has(input.targetUserId)) fail(403, '只能评价本人任务列表中的人员');
    }
    transaction(db, () => {
      for (const input of inputs) saveDraft(db, req.user!.id, input);
    });
    res.json(buildWorksheet(db, periodId, req.user!.id));
  });

  // 整表提交：可同时携带最新行内容与待提交人员；逐行独立处理并返回每行结果，单行失败不影响其他行。
  router.post('/evaluations/worksheet/submit', requireEvaluator, (req, res) => {
    const body = bodyObject(req);
    const periodId = requiredId(String(body.periodId ?? ''), '周期ID');
    const period = periodById(db, periodId);
    if (period.status !== 'open') fail(409, '当前周期已关闭或未开放');
    const allowed = new Set(tasksForUser(db, periodId, req.user!.id).map((task) => task.targetUserId));
    if (body.rows != null && !Array.isArray(body.rows)) fail(400, '评价内容格式不正确');
    const inputs = new Map<number, EvaluationPayload>();
    for (const entry of (body.rows as unknown[] | undefined) ?? []) {
      const input = parseRowPayload(entry, periodId);
      if (!allowed.has(input.targetUserId)) fail(403, '只能评价本人任务列表中的人员');
      inputs.set(input.targetUserId, input);
    }
    if (!Array.isArray(body.targetUserIds) || body.targetUserIds.length === 0) fail(400, '请选择需要提交的人员');
    if (body.targetUserIds.length > 100) fail(400, '一次提交的人员过多');
    const targetIds = body.targetUserIds.map((value) => requiredId(String(value), '被评价人ID'));
    const results: WorksheetSubmitResult[] = [];
    for (const targetUserId of Array.from(new Set(targetIds))) {
      try {
        if (!allowed.has(targetUserId)) fail(403, '只能提交本人任务列表中人员的评价');
        const input = inputs.get(targetUserId);
        let evaluationId: number;
        if (input) evaluationId = transaction(db, () => saveDraft(db, req.user!.id, input));
        else {
          const existing = db.prepare('SELECT id FROM evaluations WHERE period_id = ? AND evaluator_id = ? AND target_user_id = ?')
            .get(periodId, req.user!.id, targetUserId) as { id: number } | undefined;
          if (!existing) fail(404, '该人员尚未填写评价，请先选择评分');
          evaluationId = Number(existing.id);
        }
        submitRecord(db, req.user!.id, evaluationId);
        results.push({ targetUserId, ok: true });
      } catch (error) {
        results.push({ targetUserId, ok: false, error: error instanceof HttpError ? error.message : '提交失败，请稍后重试' });
      }
    }
    const payloadResponse: WorksheetSubmitResponse = { results, ...buildWorksheet(db, periodId, req.user!.id) };
    res.json(payloadResponse);
  });

  router.put('/evaluations/draft', requireEvaluator, (req, res) => {
    const input = payload(bodyObject(req));
    const id = transaction(db, () => saveDraft(db, req.user!.id, input));
    res.json({ evaluation: getEvaluation(db, id) });
  });

  router.get('/evaluations/:id', requireAuth, (req, res) => {
    if (req.user!.role === 'visitor') fail(403, '当前账号暂无评价权限');
    const id = requiredId(String(req.params.id)); const evaluation = getEvaluation(db, id);
    const owner = db.prepare('SELECT evaluator_id FROM evaluations WHERE id = ?').get(id) as { evaluator_id: number };
    if (req.user!.role !== 'admin' && Number(owner.evaluator_id) !== req.user!.id) fail(403, '只能查看本人填写的评价表');
    res.json({ evaluation });
  });

  router.post('/evaluations/:id/submit', requireEvaluator, (req, res) => {
    const id = requiredId(String(req.params.id));
    submitRecord(db, req.user!.id, id);
    res.json({ evaluation: getEvaluation(db, id) });
  });

  router.get('/my/department-result', requireEvaluator, (req, res) => {
    const periodId = requiredId(String(req.query.periodId ?? ''), '周期ID'); const period = periodById(db, periodId);
    if (period.status !== 'closed' || !period.resultPublishedAt) fail(404, '该周期结果尚未发布');
    const groupPath = groupPathForUser(db, req.user!.id, periodId);
    const result = aggregateResult(db, period, 'department', groupPath);
    res.json({ ...result, result });
  });

  router.get('/my/person-result', requireEvaluator, (req, res) => {
    const periodId = requiredId(String(req.query.periodId ?? ''), '周期ID'); const period = periodById(db, periodId);
    if (period.status !== 'closed' || !period.resultPublishedAt) fail(404, '该周期结果尚未发布');
    const person = evaluationPersonById(db, req.user!.id, false, periodId);
    const result = aggregateResult(db, period, 'person', person.groupPath, person);
    res.json({ ...result, result });
  });

  router.get('/reminders/mine', requireAuth, (req, res) => {
    if (req.user!.role !== 'evaluator') { res.json({ items: [] }); return; }
    const rows = db.prepare(`SELECT r.id, r.period_id, r.created_at, p.name AS period_name, p.end_at, p.status AS period_status
      FROM reminders r JOIN periods p ON p.id = r.period_id
      WHERE r.user_id = ? AND r.read_at IS NULL ORDER BY r.created_at DESC, r.id DESC`).all(req.user!.id) as unknown as Array<{
      id: number; period_id: number; created_at: string; period_name: string; end_at: string; period_status: string;
    }>;
    const items: Array<{ id: number; periodId: number; periodName: string; endAt: string; remaining: number; createdAt: string }> = [];
    const timestamp = now();
    const markRead = db.prepare('UPDATE reminders SET read_at = ? WHERE id = ? AND read_at IS NULL');
    for (const row of rows) {
      if (row.period_status !== 'open') { markRead.run(timestamp, Number(row.id)); continue; }
      const tasks = tasksForUser(db, Number(row.period_id), req.user!.id);
      const remaining = tasks.filter((task) => task.status !== 'submitted').length;
      if (remaining <= 0) { markRead.run(timestamp, Number(row.id)); continue; }
      items.push({ id: Number(row.id), periodId: Number(row.period_id), periodName: String(row.period_name),
        endAt: String(row.end_at), remaining, createdAt: String(row.created_at) });
    }
    res.json({ items });
  });

  router.post('/reminders/:id/read', requireAuth, (req, res) => {
    const id = requiredId(String(req.params.id), '提醒ID');
    const row = db.prepare('SELECT id, user_id FROM reminders WHERE id = ?').get(id) as { id: number; user_id: number } | undefined;
    if (!row) fail(404, '提醒不存在');
    if (Number(row.user_id) !== req.user!.id) fail(403, '无权操作该提醒');
    db.prepare('UPDATE reminders SET read_at = COALESCE(read_at, ?) WHERE id = ?').run(now(), id);
    res.json({ ok: true });
  });

  return router;
}
