import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { LEVELS, meaningfulLength } from '@cadre/shared';
import type { EvaluationPayload, EvaluationPerson, EvaluationView, LevelKey, MyDepartmentResult, Period, ScoreInput } from '@cadre/shared';
import { requireAuth, requireEvaluator } from '../auth.js';
import { evaluationGroupByPath, evaluationPersonById, groupAsDepartment, groupPathForUser, periodById, periodItems, rounded, tasksForUser, toPeriod } from '../domain.js';
import { transaction } from '../db.js';
import { bodyObject, fail, now, requiredId, text } from '../http.js';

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
    const current = evaluationPersonById(db, Number(row.target_user_id));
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
    group: evaluationGroupByPath(db, targetGroupPath), period, status: row.status as EvaluationView['status'], scores,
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
  const snapshotItems = periodItems(db, period.id);
  const group = evaluationGroupByPath(db, groupPath);
  const result: MyDepartmentResult & { count: number; department: ReturnType<typeof groupAsDepartment> } = {
    period, scope, group, ...(person ? { person } : {}), department: groupAsDepartment(group),
    evaluationCount: Number(totals.count), count: Number(totals.count),
    averageTotal: rounded(Number(totals.average_total ?? 0)), maxTotal: period.scores.excellent * snapshotItems.length,
    items: snapshotItems.map((item) => ({ itemCode: item.code, title: item.title, shortTitle: item.shortTitle,
      average: rounded(Number(averageMap.get(item.code) ?? 0)), maxScore: period.scores.excellent })),
  };
  return result;
}

export function createEvaluationRouter(db: DatabaseSync) {
  const router = Router();

  router.get('/periods', requireAuth, (_req, res) => {
    const open = db.prepare("SELECT * FROM periods WHERE status = 'open' ORDER BY end_at ASC, id DESC").all() as unknown as Array<Record<string, unknown>>;
    const closed = db.prepare("SELECT * FROM periods WHERE status = 'closed' ORDER BY end_at DESC, id DESC").all() as unknown as Array<Record<string, unknown>>;
    const items = [...open, ...closed].map(toPeriod);
    res.json({ items, periods: items });
  });

  router.get('/periods/current', requireAuth, (_req, res) => {
    const row = db.prepare(`SELECT * FROM periods WHERE status IN ('open', 'closed')
      ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END,
        CASE WHEN status = 'open' THEN end_at ELSE NULL END ASC,
        CASE WHEN status = 'closed' THEN end_at ELSE NULL END DESC, id DESC LIMIT 1`).get() as Record<string, unknown> | undefined;
    if (!row) fail(404, '当前没有可查看的评价周期');
    const period = periodById(db, Number(row.id));
    res.json({ period, items: periodItems(db, period.id) });
  });

  router.get('/evaluation-tasks', requireEvaluator, (req, res) => {
    let periodId: number;
    if (req.query.periodId) periodId = requiredId(String(req.query.periodId), '周期ID');
    else {
      const current = db.prepare("SELECT id FROM periods WHERE status = 'open' ORDER BY id DESC LIMIT 1").get() as { id: number } | undefined;
      if (!current) fail(404, '当前没有开放的评价周期');
      periodId = Number(current.id);
    }
    const period = periodById(db, periodId);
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

  router.put('/evaluations/draft', requireEvaluator, (req, res) => {
    const input = payload(bodyObject(req));
    const period = periodById(db, input.periodId);
    if (period.status !== 'open') fail(409, '当前周期未开放，不能保存草稿');
    if (input.targetUserId === req.user!.id) fail(403, '不能评价本人');
    const target = evaluationPersonById(db, input.targetUserId, true);
    const evaluatorGroup = groupPathForUser(db, req.user!.id);
    if (target.groupPath === evaluatorGroup) fail(403, '同一互评组内人员不互评');
    const items = periodItems(db, input.periodId);
    const itemMap = new Map(items.map((item) => [item.code, item]));
    const inputMap = new Map<string, ScoreInput>();
    for (const score of input.scores) {
      if (!itemMap.has(score.itemCode)) fail(400, '评分项目不属于该周期');
      if (inputMap.has(score.itemCode)) fail(400, '评分项目不能重复');
      inputMap.set(score.itemCode, score);
    }
    const id = transaction(db, () => {
      const timestamp = now();
      const existing = db.prepare('SELECT id, status FROM evaluations WHERE period_id = ? AND evaluator_id = ? AND target_user_id = ?')
        .get(input.periodId, req.user!.id, input.targetUserId) as { id: number; status: string } | undefined;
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
          .run(input.periodId, req.user!.id, target.departmentId, target.id, target.groupPath, target.departmentName,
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
    });
    res.json({ evaluation: getEvaluation(db, id) });
  });

  router.get('/evaluations/:id', requireAuth, (req, res) => {
    const id = requiredId(String(req.params.id)); const evaluation = getEvaluation(db, id);
    const owner = db.prepare('SELECT evaluator_id FROM evaluations WHERE id = ?').get(id) as { evaluator_id: number };
    if (req.user!.role !== 'admin' && Number(owner.evaluator_id) !== req.user!.id) fail(403, '只能查看本人填写的评价表');
    res.json({ evaluation });
  });

  router.post('/evaluations/:id/submit', requireEvaluator, (req, res) => {
    const id = requiredId(String(req.params.id));
    transaction(db, () => {
      const row = db.prepare('SELECT * FROM evaluations WHERE id = ?').get(id) as Record<string, unknown> | undefined;
      if (!row) fail(404, '评价表不存在');
      if (Number(row.evaluator_id) !== req.user!.id) fail(403, '只能提交本人填写的评价表');
      if (row.status === 'submitted') fail(409, '该评价表已提交，请勿重复提交');
      const period = periodById(db, Number(row.period_id));
      if (period.status !== 'open') fail(409, '当前周期已关闭或未开放');
      if (row.target_user_id == null) fail(409, '历史评价未关联被评价人，不能提交');
      const target = evaluationPersonById(db, Number(row.target_user_id), true);
      if (target.id === req.user!.id || target.groupPath === groupPathForUser(db, req.user!.id)) fail(403, '本人及同一互评组内人员不能互评');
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
    res.json({ evaluation: getEvaluation(db, id) });
  });

  router.get('/my/department-result', requireEvaluator, (req, res) => {
    const periodId = requiredId(String(req.query.periodId ?? ''), '周期ID'); const period = periodById(db, periodId);
    if (period.status !== 'closed' || !period.resultPublishedAt) fail(404, '该周期结果尚未发布');
    const groupPath = groupPathForUser(db, req.user!.id);
    const result = aggregateResult(db, period, 'department', groupPath);
    res.json({ ...result, result });
  });

  router.get('/my/person-result', requireEvaluator, (req, res) => {
    const periodId = requiredId(String(req.query.periodId ?? ''), '周期ID'); const period = periodById(db, periodId);
    if (period.status !== 'closed' || !period.resultPublishedAt) fail(404, '该周期结果尚未发布');
    const person = evaluationPersonById(db, req.user!.id);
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
