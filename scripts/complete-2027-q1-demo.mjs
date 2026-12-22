import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const periodId = 2; // 2027年第1季度；执行前仍按年度季度校验。
const databasePath = resolve('data/cadre-review.db');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupDirectory = resolve('backups', `q1-demo-${stamp}`);
mkdirSync(backupDirectory, { recursive: true });
const backupPath = resolve(backupDirectory, 'cadre-review-before.db');

const db = new DatabaseSync(databasePath);
db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 15000;');
db.prepare('VACUUM INTO ?').run(backupPath);

const period = db.prepare('SELECT * FROM periods WHERE id = ? AND year = 2027 AND quarter = 1').get(periodId);
if (!period) throw new Error('未找到2027年第1季度，已停止写入。');
if (period.status !== 'open') throw new Error(`周期当前状态为${period.status}，只有开放周期可自动补齐。`);
const items = JSON.parse(period.items_json);
const scoreValues = JSON.parse(period.scores_json);
const users = db.prepare(`SELECT u.id, u.name, u.department_id, d.name AS department_name,
  d.full_path AS department_path, d.company,
  COALESCE(NULLIF(d.evaluation_group_path, ''), d.full_path) AS group_path
  FROM users u JOIN departments d ON d.id = u.department_id
  WHERE u.role = 'evaluator' AND u.is_active = 1 AND d.is_active = 1 ORDER BY u.id`).all();
if (users.length !== 33 || items.length < 1) throw new Error('人员或评价项数量异常，已停止写入。');

function hash(a, b, c) {
  let value = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) >>> 0;
  value = Math.imul(value ^ (value >>> 13), 1274126177) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}
function generatedLevel(a, b, c) {
  const bucket = hash(a, b, c) % 100;
  return bucket < 18 ? 'excellent' : bucket < 68 ? 'good' : bucket < 92 ? 'average' : 'poor';
}
function commentFor(level, item) {
  const name = item.short_title || item.shortTitle || item.title;
  if (level === 'excellent') return `【验证数据】${name}方面表现突出，跨部门反馈及时，事项均能按节点落实，并能主动同步风险和提出可行方案。`;
  if (level === 'poor') return `【验证数据】${name}方面仍有改进空间，部分协同事项需要提醒，建议进一步明确责任人和反馈时限。`;
  if (level === 'good') return `【验证数据】${name}方面整体配合顺畅，主要事项能够按计划完成，个别节点仍可继续优化。`;
  return `【验证数据】${name}方面基本完成协作要求，但信息同步和反馈及时性仍需加强。`;
}
function lengthWithoutWhitespace(value) {
  return Array.from(String(value || '').replace(/\s/g, '')).length;
}

const findEvaluation = db.prepare('SELECT * FROM evaluations WHERE period_id = ? AND evaluator_id = ? AND target_user_id = ?');
const findScores = db.prepare('SELECT item_code, level, comment FROM evaluation_scores WHERE evaluation_id = ?');
const insertEvaluation = db.prepare(`INSERT INTO evaluations
  (period_id, evaluator_id, target_department_id, target_user_id, target_group_path, target_name, target_path, target_company,
   status, reason, positive, improvement, suggestion, submitted_at, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?, ?, ?, ?, ?, ?, ?)`);
const updateEvaluation = db.prepare(`UPDATE evaluations SET status = 'submitted', positive = ?, improvement = ?, suggestion = ?,
  submitted_at = ?, updated_at = ?, return_reason = NULL WHERE id = ? AND status = 'draft'`);
const deleteScores = db.prepare('DELETE FROM evaluation_scores WHERE evaluation_id = ?');
const insertScore = db.prepare(`INSERT INTO evaluation_scores
  (evaluation_id, item_code, level, score, comment, item_title, item_short_title, item_prompt, anchors_json)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);

let inserted = 0;
let completedDrafts = 0;
let skippedSubmitted = 0;
let expected = 0;
const now = Date.now();

db.exec('BEGIN IMMEDIATE');
try {
  for (const evaluator of users) {
    for (const target of users) {
      if (target.group_path === evaluator.group_path) continue;
      expected += 1;
      const existing = findEvaluation.get(periodId, evaluator.id, target.id);
      if (existing?.status === 'submitted') { skippedSubmitted += 1; continue; }
      const oldScores = existing ? findScores.all(existing.id) : [];
      const oldMap = new Map(oldScores.map((score) => [score.item_code, score]));
      const timestamp = new Date(now - (hash(evaluator.id, target.id, 99) % 10080) * 60000).toISOString();
      const createdAt = existing?.created_at || timestamp;
      const positive = existing?.positive || `【验证数据】${target.name}在跨部门配合中整体响应积极，能够围绕共同目标推进事项。`;
      const improvement = existing?.improvement || '【验证数据】建议继续加强关键节点的信息同步，减少等待和重复确认。';
      const suggestion = existing?.suggestion || '【验证数据】仅用于系统功能验证，不作为实际绩效评价或干部考核结论。';
      let evaluationId;
      if (existing) {
        evaluationId = existing.id;
        updateEvaluation.run(positive, improvement, suggestion, timestamp, timestamp, evaluationId);
        completedDrafts += 1;
      } else {
        const result = insertEvaluation.run(periodId, evaluator.id, target.department_id, target.id, target.group_path,
          target.department_name, target.department_path, target.company, existing?.reason || '', positive, improvement,
          suggestion, timestamp, createdAt, timestamp);
        evaluationId = Number(result.lastInsertRowid);
        inserted += 1;
      }
      deleteScores.run(evaluationId);
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        const old = oldMap.get(item.code);
        const level = old?.level && ['excellent', 'good', 'average', 'poor'].includes(old.level)
          ? old.level : generatedLevel(evaluator.id, target.id, index + 1);
        let comment = old?.comment || commentFor(level, item);
        if ((level === 'excellent' || level === 'poor') && lengthWithoutWhitespace(comment) < 10) comment = commentFor(level, item);
        insertScore.run(evaluationId, item.code, level, scoreValues[level], comment,
          item.title, item.short_title || item.shortTitle, item.prompt, JSON.stringify(item.anchors));
      }
    }
  }
  const violations = db.prepare('PRAGMA foreign_key_check').all();
  if (violations.length) throw new Error('外键校验失败，事务已回滚。');
  db.exec('COMMIT');
} catch (error) {
  db.exec('ROLLBACK');
  db.close();
  throw error;
}

const summary = db.prepare(`SELECT COUNT(*) AS submitted, COUNT(DISTINCT evaluator_id) AS evaluators
  FROM evaluations WHERE period_id = ? AND status = 'submitted'`).get(periodId);
const average = db.prepare(`SELECT ROUND(AVG(total), 2) AS average_total FROM (
  SELECT e.id, SUM(s.score) AS total FROM evaluations e JOIN evaluation_scores s ON s.evaluation_id = e.id
  WHERE e.period_id = ? AND e.status = 'submitted' GROUP BY e.id)`).get(periodId);
const levels = db.prepare(`SELECT s.level, COUNT(*) AS count FROM evaluations e JOIN evaluation_scores s ON s.evaluation_id = e.id
  WHERE e.period_id = ? AND e.status = 'submitted' GROUP BY s.level ORDER BY s.level`).all(periodId);
console.log(JSON.stringify({ period: period.name, expected, inserted, completedDrafts, skippedSubmitted,
  submitted: Number(summary.submitted), evaluators: Number(summary.evaluators), averageTotal: average.average_total,
  levels, backup: backupPath }, null, 2));
if (Number(summary.submitted) !== expected || Number(summary.evaluators) !== users.length) {
  db.close();
  throw new Error('提交数量校验失败，请检查输出。');
}
db.close();
