import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db.js';

test('旧部门评价库无损迁移：映射首名active人员、合并组路径并保留评分和外键', () => {
  const directory = mkdtempSync(join(tmpdir(), 'cadre-migration-test-'));
  const path = join(directory, 'legacy.sqlite');
  const legacy = new DatabaseSync(path);
  try {
    legacy.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE departments (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, company TEXT NOT NULL, full_path TEXT NOT NULL UNIQUE,
        sort_order INTEGER NOT NULL, is_active INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE users (
        id INTEGER PRIMARY KEY, phone TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL,
        role TEXT NOT NULL, department_id INTEGER REFERENCES departments(id), position TEXT NOT NULL,
        is_active INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE periods (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, year INTEGER NOT NULL, quarter INTEGER NOT NULL,
        start_at TEXT NOT NULL, end_at TEXT NOT NULL, status TEXT NOT NULL, scores_json TEXT NOT NULL,
        items_json TEXT NOT NULL, result_published_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(year, quarter));
      CREATE UNIQUE INDEX one_open_period ON periods(status) WHERE status = 'open';
      CREATE TABLE evaluations (
        id INTEGER PRIMARY KEY, period_id INTEGER NOT NULL REFERENCES periods(id), evaluator_id INTEGER NOT NULL REFERENCES users(id),
        target_department_id INTEGER NOT NULL REFERENCES departments(id), target_name TEXT NOT NULL,
        target_path TEXT NOT NULL, target_company TEXT NOT NULL, status TEXT NOT NULL,
        reason TEXT NOT NULL, positive TEXT NOT NULL, improvement TEXT NOT NULL, suggestion TEXT NOT NULL,
        submitted_at TEXT, return_reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        UNIQUE(period_id, evaluator_id, target_department_id));
      CREATE TABLE evaluation_scores (
        id INTEGER PRIMARY KEY, evaluation_id INTEGER NOT NULL REFERENCES evaluations(id) ON DELETE CASCADE,
        item_code TEXT NOT NULL, level TEXT, score REAL, comment TEXT NOT NULL, item_title TEXT NOT NULL,
        item_short_title TEXT NOT NULL, item_prompt TEXT NOT NULL, anchors_json TEXT NOT NULL,
        UNIQUE(evaluation_id, item_code));
      INSERT INTO departments VALUES
        (1, '技术中心', '天瑞公司', '天瑞公司/技术中心', 1, 1, '2026-01-01', '2026-01-01'),
        (2, '销售科', '天瑞公司', '天瑞公司/商务中心/销售二部/销售科', 2, 1, '2026-01-01', '2026-01-01');
      INSERT INTO users VALUES
        (1, '18531243057', '梁三龙', 'legacy', 'evaluator', 1, '总监', 1, '2026-01-01', '2026-01-01'),
        (2, '15529598972', '张旭', 'legacy', 'evaluator', 2, '副部长', 1, '2026-01-01', '2026-01-01'),
        (3, '13000000000', '同部门另一人', 'legacy', 'evaluator', 2, '经理', 1, '2026-01-01', '2026-01-01');
      INSERT INTO periods VALUES
        (1, '旧周期', 2025, 4, '2025-10-01', '2025-12-31', 'closed', '{"excellent":3,"good":2,"average":1,"poor":0}',
         '[]', NULL, '2025-10-01', '2025-12-31');
      INSERT INTO evaluations VALUES
        (9, 1, 1, 2, '销售科', '天瑞公司/商务中心/销售二部/销售科', '天瑞公司', 'submitted',
         '保留这条至少十个字的原始评选理由', '原肯定意见', '原改进意见', '原建议',
         '2025-12-01T08:00:00.000Z', NULL, '2025-11-01', '2025-12-01');
      INSERT INTO evaluation_scores VALUES
        (7, 9, 'response', 'good', 2, '原始事项说明', '原标题', '响应', '原提示', '{"good":"原良好描述"}');
    `);
    legacy.close();

    const db = openDatabase(path);
    try {
      assert.equal(Number((db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number }).count), 3);
      assert.equal(Number((db.prepare('SELECT COUNT(*) AS count FROM periods').get() as { count: number }).count), 1);
      db.prepare(`INSERT INTO periods
        (name, year, quarter, start_at, end_at, status, scores_json, items_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('同季度第二周期', 2025, 4, '2025-10-01', '2025-12-31', 'closed',
          '{"excellent":3,"good":2,"average":1,"poor":0}', '[]', '2025-10-01', '2025-12-31');
      assert.equal(Number((db.prepare('SELECT COUNT(*) AS count FROM periods WHERE year = 2025 AND quarter = 4').get() as { count: number }).count), 2, '迁移后同一季度可创建多份周期');
      assert.equal(Number((db.prepare('SELECT COUNT(*) AS count FROM evaluations').get() as { count: number }).count), 1);
      assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'one_open_period'").get(), undefined, '旧单开放周期索引须删除且不影响业务数据');
      assert.equal(Number((db.prepare('SELECT allow_same_department FROM periods WHERE id = 1').get() as { allow_same_department: number }).allow_same_department), 0, '旧周期默认关闭同部门互评');
      const evaluation = db.prepare('SELECT * FROM evaluations WHERE id = 9').get() as Record<string, unknown>;
      assert.equal(Number(evaluation.target_user_id), 2, '映射原目标部门首名active人员');
      assert.equal(Number(evaluation.target_department_id), 2);
      assert.equal(evaluation.target_group_path, '天瑞公司/商务中心/销售二部');
      assert.equal(evaluation.reason, '保留这条至少十个字的原始评选理由');
      assert.equal(evaluation.status, 'submitted'); assert.equal(evaluation.submitted_at, '2025-12-01T08:00:00.000Z');
      const score = db.prepare('SELECT * FROM evaluation_scores WHERE id = 7').get() as Record<string, unknown>;
      assert.equal(Number(score.evaluation_id), 9); assert.equal(score.comment, '原始事项说明'); assert.equal(Number(score.score), 2);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
      assert.equal(Number((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys), 1);
      assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name LIKE '%legacy'").get(), undefined);
      // 新结构允许另一条人员评价，并对相同目标组合执行唯一约束。
      db.prepare(`INSERT INTO evaluations (period_id, evaluator_id, target_department_id, target_user_id, target_group_path,
        target_name, target_path, target_company, status, reason, positive, improvement, suggestion, created_at, updated_at)
        VALUES (1, 2, 1, 1, '天瑞公司/技术中心', '技术中心', '天瑞公司/技术中心', '天瑞公司', 'draft', '', '', '', '', '2026-01-01', '2026-01-01')`).run();
      assert.throws(() => db.prepare(`INSERT INTO evaluations (period_id, evaluator_id, target_department_id, target_user_id, target_group_path,
        target_name, target_path, target_company, status, reason, positive, improvement, suggestion, created_at, updated_at)
        VALUES (1, 2, 1, 1, '天瑞公司/技术中心', '技术中心', '天瑞公司/技术中心', '天瑞公司', 'draft', '', '', '', '', '2026-01-01', '2026-01-01')`).run());
    } finally { db.close(); }
  } finally {
    try { legacy.close(); } catch { /* already closed before migration */ }
    rmSync(directory, { recursive: true, force: true });
  }
});
