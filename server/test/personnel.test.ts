import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Express } from 'express';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { createApp } from '../src/app.js';
import { openDatabase, transaction } from '../src/db.js';
import { tasksForUser } from '../src/domain.js';
import { HttpError } from '../src/http.js';
import { initializePersonnel, periodParticipants } from '../src/participants.js';
import { ADMIN_PASSWORD, ADMIN_PHONE, INITIAL_PASSWORD, roster } from '../src/seed.js';
import { dispatchPeriodNotices, notificationSummary, queuePeriodNotices, wecomNotificationsEnabled } from '../src/wecomNotices.js';
import { FakeWecom } from './helpers/fakeWecom.js';
import { resolveWecomAccount } from '../src/wecomAccounts.js';

describe('人员组、本期参与名单和开启通知', () => {
  let db: DatabaseSync;
  let app: Express;
  let admin: ReturnType<typeof request.agent>;
  let service: FakeWecom;
  let year: number;
  beforeEach(async () => {
    db = openDatabase(':memory:'); service = new FakeWecom(); year = 2034;
    service.mobileUsers = new Map(roster.map((person, index) => [person[2], `member.${index + 1}`]));
    app = createApp({ db, wecom: service, serveStatic: false, secureCookies: false });
    admin = request.agent(app);
    await admin.post('/api/auth/login/password').send({ phone: ADMIN_PHONE, password: ADMIN_PASSWORD }).expect(200);
  });
  afterEach(() => db.close());
  function cycle(extra: Record<string, unknown> = {}) {
    const next = ++year;
    return admin.post('/api/admin/periods').send({ year: next, quarter: 1, name: `${next}年测试周期`, startAt: `${next}-01-01T00:00:00.000Z`, endAt: `${next}-03-31T23:59:59.000Z`, ...extra });
  }
  async function person(id: number) {
    const agent = request.agent(app);
    await agent.post('/api/auth/login/password').send({ phone: roster[id - 1][2], password: INITIAL_PASSWORD }).expect(200);
    return agent;
  }
  const payload = (periodId: number, targetUserId: number) => ({ periodId, targetUserId, scores: ['response', 'closure', 'information', 'dispute', 'management'].map((itemCode) => ({ itemCode, level: 'good', comment: '' })) });

  test('原有干部迁入默认人员组与原周期名单，重复启动不会重建已修改的组', async () => {
    const groups = await admin.get('/api/admin/personnel-groups').expect(200);
    const original = groups.body.items.find((group: { name: string }) => group.name === '干部人员名单');
    assert.equal(original.memberCount, 33); assert.equal(periodParticipants(db, 1).length, 33);
    await admin.put(`/api/admin/personnel-groups/${original.id}`).send({ name: '维护后的名单', memberIds: [1, 2] }).expect(200);
    initializePersonnel(db);
    const after = await admin.get(`/api/admin/personnel-groups/${original.id}`).expect(200);
    assert.deepEqual(after.body.group.memberIds, [1, 2]); assert.equal(after.body.group.name, '维护后的名单');
    assert.equal(tasksForUser(db, 1, 1).length, 32);
  });
  test('人员组支持重叠成员与明细，管理员之外不可维护，新增人员可同时入组', async () => {
    const created = await admin.post('/api/admin/personnel-groups').send({ name: '生产管理组', memberIds: [1, 2, 2] }).expect(201);
    const id = created.body.group.id;
    assert.deepEqual(created.body.group.memberIds, [1, 2]);
    const detail = await admin.get(`/api/admin/personnel-groups/${id}`).expect(200);
    assert.equal(detail.body.members.length, 2);
    const other = await admin.post('/api/admin/personnel-groups').send({ name: '专项组', memberIds: [2, 3] }).expect(201);
    assert.equal(other.body.group.memberCount, 2);
    const evaluator = await person(1);
    await evaluator.post('/api/admin/personnel-groups').send({ name: '越权', memberIds: [1] }).expect(403);
    await admin.post('/api/admin/personnel-groups').send({ name: '非法成员', memberIds: [34] }).expect(400);
    const added = await admin.post('/api/admin/users').send({ name: '新干部', phone: '13900000991', departmentId: 1, personnelGroupIds: [id] }).expect(201);
    const refreshed = await admin.get(`/api/admin/personnel-groups/${id}`).expect(200);
    assert.ok(refreshed.body.group.memberIds.includes(added.body.user.id));
    await admin.post('/api/admin/users').send({ name: '无效组人员', phone: '13900000992', departmentId: 1, personnelGroupIds: [999999] }).expect(400);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users WHERE phone=?').get('13900000992')!.n, 0);
  });
  test('新增和编辑人员时手机号可选，多个无手机号人员可共存', async () => {
    const first = await admin.post('/api/admin/users').send({ name: '无手机甲', departmentId: 1 }).expect(201);
    const second = await admin.post('/api/admin/users').send({ name: '无手机乙', phone: '', departmentId: 1 }).expect(201);
    assert.equal(first.body.user.phone, ''); assert.equal(second.body.user.phone, '');
    assert.notEqual(db.prepare('SELECT phone FROM users WHERE id=?').get(first.body.user.id)!.phone, '');
    const list = await admin.get('/api/admin/users?search=无手机').expect(200);
    assert.equal(list.body.items.filter((user: { name: string }) => user.name.startsWith('无手机')).length, 2);
    await admin.post('/api/admin/users').send({ name: '错手机', phone: '123', departmentId: 1 }).expect(400);
    await admin.put(`/api/admin/users/${first.body.user.id}`).send({ phone: '' }).expect(200);
    const updated = await admin.get('/api/admin/users?search=无手机甲').expect(200);
    assert.equal(updated.body.items.find((user: { id: number }) => user.id === first.body.user.id).phone, '');
    const added = await admin.post('/api/admin/users').send({ name: '补手机', phone: '13900000993', departmentId: 1 }).expect(201);
    const changed = await admin.put(`/api/admin/users/${added.body.user.id}`).send({ phone: '13900000994' }).expect(200);
    assert.equal(changed.body.user.phone, '13900000994');
  });
  test('新建周期可按多个组去重选人，也能只选组中一部分成员', async () => {
    const one = await admin.post('/api/admin/personnel-groups').send({ name: '甲组', memberIds: [1, 2] }).expect(201);
    const two = await admin.post('/api/admin/personnel-groups').send({ name: '乙组', memberIds: [2, 3] }).expect(201);
    const response = await cycle({ personnelGroupIds: [one.body.group.id, two.body.group.id] }).expect(201);
    assert.equal(response.body.period.participantCount, 3);
    const members = await admin.get(`/api/admin/periods/${response.body.period.id}/items`).expect(200);
    assert.deepEqual(members.body.participants.map((item: { id: number }) => item.id), [1, 2, 3]);
    const partial = await cycle({ personnelGroupIds: [one.body.group.id, two.body.group.id], participantIds: [1, 3] }).expect(201);
    assert.equal(partial.body.period.participantCount, 2);
    assert.equal(partial.body.period.personnelGroups.length, 2);
  });
  test('无效、停用、管理员或空名单不会创建半成品周期，同互评组不可单独开启', async () => {
    const count = Number(db.prepare('SELECT COUNT(*) AS n FROM periods').get()!.n);
    for (const ids of [[], [34], [999999], [1, '2'], [-1]]) await cycle({ participantIds: ids }).expect(400);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM periods').get()!.n, count);
    db.prepare('UPDATE users SET is_active=0 WHERE id=2').run();
    await cycle({ participantIds: [1, 2] }).expect(400);
    const same = await cycle({ participantIds: [7, 8] }).expect(201);
    await admin.post(`/api/admin/periods/${same.body.period.id}/open`).expect(409);
    assert.equal(service.opened.length, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wecom_notifications').get()!.n, 0);
  });
  test('同部门互评开关默认关闭，开启后同组可互评且仍不能自评', async () => {
    const defaultCreated = await cycle({ participantIds: [7, 8] }).expect(201);
    const defaultId = defaultCreated.body.period.id;
    assert.equal(defaultCreated.body.period.allowSameDepartment, false);
    await admin.post(`/api/admin/periods/${defaultId}/open`).expect(409);
    for (const invalid of ['true', 1, null]) {
      await admin.put(`/api/admin/periods/${defaultId}`).send({ allowSameDepartment: invalid }).expect(400);
    }
    const toggled = await admin.put(`/api/admin/periods/${defaultId}`).send({ allowSameDepartment: true }).expect(200);
    assert.equal(toggled.body.period.allowSameDepartment, true);

    const created = await cycle({ participantIds: [7, 8], allowSameDepartment: true }).expect(201);
    const id = created.body.period.id;
    assert.equal(created.body.period.allowSameDepartment, true);
    await admin.post(`/api/admin/periods/${id}/open`).expect(200);
    await admin.put(`/api/admin/periods/${id}`).send({ allowSameDepartment: false }).expect(409);

    assert.deepEqual(tasksForUser(db, id, 7).map((task) => task.targetUserId), [8]);
    assert.deepEqual(tasksForUser(db, id, 8).map((task) => task.targetUserId), [7]);
    const dashboard = await admin.get(`/api/admin/dashboard?periodId=${id}`).expect(200);
    assert.equal(dashboard.body.stats.expected, 2);
    const people = await admin.get(`/api/admin/progress?periodId=${id}&view=people`).expect(200);
    assert.equal(people.body.items.reduce((sum: number, item: { total: number }) => sum + item.total, 0), 2);
    const groups = await admin.get(`/api/admin/progress?periodId=${id}&view=departments`).expect(200);
    assert.equal(groups.body.items.reduce((sum: number, item: { total: number }) => sum + item.total, 0), 2);
    assert.equal(groups.body.items[0].notStarted, 2);

    const seven = await person(7);
    const eight = await person(8);
    await seven.put('/api/evaluations/draft').send(payload(id, 7)).expect(403);
    const first = await seven.put('/api/evaluations/draft').send(payload(id, 8)).expect(200);
    await seven.post(`/api/evaluations/${first.body.evaluation.id}/submit`).expect(200);
    const second = await eight.put('/api/evaluations/draft').send(payload(id, 7)).expect(200);
    await eight.post(`/api/evaluations/${second.body.evaluation.id}/submit`).expect(200);

    const completed = await admin.get(`/api/admin/dashboard?periodId=${id}`).expect(200);
    assert.equal(completed.body.stats.submitted, 2);
    assert.equal(completed.body.stats.completionRate, 100);
  });  test('本期任务、个人进度、组进度和导出都只覆盖被选中的成员', async () => {
    const created = await cycle({ participantIds: [1, 2, 7, 8] }).expect(201); const id = created.body.period.id;
    await admin.post(`/api/admin/periods/${id}/open`).expect(200);
    const dashboard = await admin.get(`/api/admin/dashboard?periodId=${id}`).expect(200);
    assert.equal(dashboard.body.stats.evaluators, 4); assert.equal(dashboard.body.stats.expected, 10);
    assert.deepEqual(tasksForUser(db, id, 7).map((task) => task.targetUserId), [1, 2]);
    const people = await admin.get(`/api/admin/progress?periodId=${id}&view=people`).expect(200);
    assert.equal(people.body.total, 4); assert.equal(people.body.items.reduce((sum: number, item: { total: number }) => sum + item.total, 0), 10);
    const groups = await admin.get(`/api/admin/progress?periodId=${id}&view=departments`).expect(200);
    assert.equal(groups.body.items.reduce((sum: number, item: { total: number }) => sum + item.total, 0), 10);
    assert.ok(groups.body.items.every((item: { notStarted: number }) => item.notStarted >= 0));
    const exported = await admin.get(`/api/admin/results/export?periodId=${id}`).buffer(true).parse((res, done) => { const chunks: Buffer[] = []; res.on('data', (chunk) => chunks.push(Buffer.from(chunk))); res.on('end', () => done(null, Buffer.concat(chunks))); }).expect(200);
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(exported.body);
    const matrix = workbook.worksheets.find((sheet) => sheet.name.includes('矩阵'))!;
    assert.ok(matrix); assert.equal(JSON.stringify(matrix.getSheetValues()).includes('段晓峰'), false);
  });
  test('未入选干部不能通过猜测周期或直接写接口查看和填写本期评价', async () => {
    const created = await cycle({ participantIds: [1, 2] }).expect(201); const id = created.body.period.id;
    await admin.post(`/api/admin/periods/${id}/open`).expect(200);
    const outsider = await person(3);
    assert.equal((await outsider.get('/api/periods').expect(200)).body.items.some((period: { id: number }) => period.id === id), false);
    for (const path of [`/api/evaluation-tasks?periodId=${id}`, `/api/evaluations/worksheet?periodId=${id}`]) await outsider.get(path).expect(403);
    await outsider.put('/api/evaluations/draft').send(payload(id, 1)).expect(403);
    const member = await person(1);
    await member.put('/api/evaluations/draft').send(payload(id, 3)).expect(403);
    const draft = await member.put('/api/evaluations/draft').send(payload(id, 2)).expect(200);
    await member.post(`/api/evaluations/${draft.body.evaluation.id}/submit`).expect(200);
    await admin.post(`/api/admin/periods/${id}/close`).expect(200);
    await admin.post(`/api/admin/periods/${id}/publish-result`).send({ publish: true }).expect(200);
    await outsider.get(`/api/my/department-result?periodId=${id}`).expect(403);
    await outsider.get(`/api/my/person-result?periodId=${id}`).expect(403);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM evaluations WHERE period_id=?').get(id)!.n, 1);
  });
  test('开启时固定成员信息、部门和互评组，后续改组、调部门或停用不会改写历史名单', async () => {
    const group = await admin.post('/api/admin/personnel-groups').send({ name: '历史名单组', memberIds: [1, 2] }).expect(201);
    const created = await cycle({ personnelGroupIds: [group.body.group.id] }).expect(201); const id = created.body.period.id;
    await admin.put('/api/admin/users/2').send({ name: '开启前姓名', departmentId: 3 }).expect(200);
    await admin.post(`/api/admin/periods/${id}/open`).expect(200);
    await admin.put('/api/admin/personnel-groups/'+group.body.group.id).send({ name: '后来改名的组', memberIds: [3] }).expect(200);
    await admin.put('/api/admin/users/2').send({ name: '开启后姓名', departmentId: 1, isActive: false }).expect(200);
    const tasks = tasksForUser(db, id, 1);
    assert.equal(tasks.length, 1); assert.equal(tasks[0].person.name, '开启前姓名'); assert.equal(tasks[0].person.departmentId, 3);
    const details = await admin.get(`/api/admin/periods/${id}/items`).expect(200);
    assert.equal(details.body.period.personnelGroups[0].name, '历史名单组'); assert.equal(details.body.participants.length, 2);
    await admin.put(`/api/admin/periods/${id}`).send({ name: '开启后修改基本信息', participantIds: [1, 2] }).expect(200);
    await admin.delete('/api/admin/personnel-groups/'+group.body.group.id).expect(200);
    assert.equal(periodParticipants(db, id).length, 2);
    const member = await person(1);
    const saved = await member.put('/api/evaluations/draft').send(payload(id, 2)).expect(200);
    assert.equal(saved.body.evaluation.person.name, '开启前姓名');
    await admin.put(`/api/admin/periods/${id}`).send({ participantIds: [1, 3] }).expect(200);
    assert.deepEqual(periodParticipants(db, id).map((person) => person.id), [1, 3]);
    assert.equal(db.prepare('SELECT id FROM evaluations WHERE id=?').get(saved.body.evaluation.id), undefined);
  });
  test('进行中、已关闭及结果已发布周期均可编辑，移除人员双向删除评价且保留其他周期与留任成员记录', async () => {
    const one = await person(1); const three = await person(3); const four = await person(4);
    const historicalCount = db.prepare('SELECT COUNT(*) AS n FROM evaluations WHERE period_id=1').get()!.n;
    const group = await admin.post('/api/admin/personnel-groups').send({ name: '调整后人员组', memberIds: [1, 2, 4] }).expect(201);
    for (const state of ['open', 'closed', 'published']) {
      const created = await cycle({ participantIds: [1, 2, 3] }).expect(201); const id = created.body.period.id;
      await admin.post(`/api/admin/periods/${id}/open`).expect(200);
      const keep = await one.put('/api/evaluations/draft').send(payload(id, 2)).expect(200);
      await one.post(`/api/evaluations/${keep.body.evaluation.id}/submit`).expect(200);
      const removedTarget = await one.put('/api/evaluations/draft').send(payload(id, 3)).expect(200);
      await one.post(`/api/evaluations/${removedTarget.body.evaluation.id}/submit`).expect(200);
      const removedEvaluator = await three.put('/api/evaluations/draft').send(payload(id, 1)).expect(200);
      await admin.post(`/api/admin/progress/users/3/remind?periodId=${id}`).expect(201);
      if (state !== 'open') await admin.post(`/api/admin/periods/${id}/close`).expect(200);
      if (state === 'published') await admin.post(`/api/admin/periods/${id}/publish-result`).send({ publish: true }).expect(200);
      const before = (await admin.get(`/api/admin/periods/${id}/items`).expect(200)).body;
      const beforeEvaluation = db.prepare('SELECT * FROM evaluations WHERE id=?').get(keep.body.evaluation.id);
      const beforeScores = db.prepare('SELECT * FROM evaluation_scores WHERE evaluation_id=? ORDER BY id').all(keep.body.evaluation.id);
      const update = { name: `二次修改-${state}`, year: 2045, quarter: 3, startAt: '2045-07-01T08:30:12.000Z', endAt: '2045-09-30T09:31:45.000Z', participantIds: [1, 2, 4], personnelGroupIds: [group.body.group.id] };
      const changed = await admin.put(`/api/admin/periods/${id}`).send(update).expect(200);
      for (const key of ['name', 'year', 'quarter', 'startAt', 'endAt'] as const) assert.equal(changed.body.period[key], update[key]);
      assert.equal(changed.body.deletedEvaluationCount, 2);
      assert.equal(changed.body.period.status, before.period.status);
      assert.equal(changed.body.period.resultPublishedAt, before.period.resultPublishedAt);
      assert.deepEqual(changed.body.period.scores, before.period.scores);
      assert.deepEqual(changed.body.items, before.items);
      assert.equal(changed.body.period.participantCount, 3);
      assert.deepEqual(changed.body.period.personnelGroups, [{ id: group.body.group.id, name: '调整后人员组' }]);
      assert.deepEqual(periodParticipants(db, id).map((person) => person.id), [1, 2, 4]);
      assert.deepEqual(db.prepare('SELECT * FROM evaluations WHERE id=?').get(keep.body.evaluation.id), beforeEvaluation);
      assert.deepEqual(db.prepare('SELECT * FROM evaluation_scores WHERE evaluation_id=? ORDER BY id').all(keep.body.evaluation.id), beforeScores);
      for (const removed of [removedTarget, removedEvaluator]) {
        assert.equal(db.prepare('SELECT id FROM evaluations WHERE id=?').get(removed.body.evaluation.id), undefined);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM evaluation_scores WHERE evaluation_id=?').get(removed.body.evaluation.id)!.n, 0);
      }
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reminders WHERE period_id=? AND user_id=3').get(id)!.n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wecom_notifications WHERE period_id=? AND user_id=3').get(id)!.n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM evaluations WHERE period_id=1').get()!.n, historicalCount);
      await three.get(`/api/evaluations/worksheet?periodId=${id}`).expect(403);
      const addedTasks = await four.get(`/api/evaluations/worksheet?periodId=${id}`).expect(200);
      assert.equal(addedTasks.body.rows.length, 2);
      if (state === 'open') await four.put('/api/evaluations/draft').send(payload(id, 1)).expect(200);
      else await four.put('/api/evaluations/draft').send(payload(id, 1)).expect(409);
      const dashboard = await admin.get(`/api/admin/dashboard?periodId=${id}`).expect(200);
      assert.equal(dashboard.body.stats.expected, 6); assert.equal(dashboard.body.stats.submitted, 1);
      const results = await admin.get(`/api/admin/results?periodId=${id}`).expect(200);
      assert.equal(results.body.items.reduce((sum: number, item: { count: number }) => sum + item.count, 0), 1);
      if (state === 'published') {
        const two = await person(2);
        const result = await two.get(`/api/my/person-result?periodId=${id}`).expect(200);
        assert.equal(result.body.averageTotal, 10);
        await three.get(`/api/my/person-result?periodId=${id}`).expect(403);
      }
      const exported = await admin.get(`/api/admin/results/export?periodId=${id}`).buffer(true).parse((res, done) => { const chunks: Buffer[] = []; res.on('data', (chunk) => chunks.push(Buffer.from(chunk))); res.on('end', () => done(null, Buffer.concat(chunks))); }).expect(200);
      const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(exported.body);
      assert.equal(workbook.getWorksheet('评价明细')!.rowCount, 2);
      const audit = db.prepare("SELECT metadata_json FROM audit_logs WHERE action='修改周期' AND entity_id=? ORDER BY id DESC LIMIT 1").get(String(id)) as { metadata_json: string };
      assert.equal(JSON.parse(audit.metadata_json).deletedEvaluationCount, 2);
    }
  });

  test('已开启周期编辑校验失败时整体回滚，非管理员不可编辑且评价项保持锁定', async () => {
    const created = await cycle({ participantIds: [1, 2, 3] }).expect(201); const id = created.body.period.id;
    await admin.post(`/api/admin/periods/${id}/open`).expect(200);
    const one = await person(1);
    const saved = await one.put('/api/evaluations/draft').send(payload(id, 3)).expect(200);
    const before = (await admin.get(`/api/admin/periods/${id}/items`).expect(200)).body;
    await one.put(`/api/admin/periods/${id}`).send({ name: '越权修改' }).expect(403);
    const invalid: Array<[Record<string, unknown>, number]> = [
      [{ participantIds: [1] }, 409], [{ participantIds: [] }, 400], [{ participantIds: [7, 8] }, 409],
      [{ participantIds: [1, 999999] }, 400], [{ participantIds: [1, 34] }, 400],
      [{ participantIds: [1, 2], personnelGroupIds: [999999] }, 400],
      [{ endAt: before.period.startAt }, 400], [{ startAt: 'invalid' }, 400],
      [{ year: 1999 }, 400], [{ quarter: 5 }, 400], [{ items: before.items }, 409],
    ];
    for (const [extra, status] of invalid) {
      await admin.put(`/api/admin/periods/${id}`).send({ name: '校验失败不能保存', ...extra }).expect(status);
      assert.deepEqual((await admin.get(`/api/admin/periods/${id}/items`).expect(200)).body, before);
      assert.ok(db.prepare('SELECT id FROM evaluations WHERE id=?').get(saved.body.evaluation.id));
    }
    const duplicate = await cycle({ year: before.period.year, name: '同名校验周期' }).expect(201);
    await admin.put(`/api/admin/periods/${id}`).send({ name: duplicate.body.period.name, participantIds: [1, 2] }).expect(409);
    assert.deepEqual((await admin.get(`/api/admin/periods/${id}/items`).expect(200)).body, before);
  });

  test('二次修改同部门互评规则时删除失效记录和评分，重新允许时增加互评任务', async () => {
    const created = await cycle({ participantIds: [1, 7, 8], allowSameDepartment: true }).expect(201); const id = created.body.period.id;
    await admin.post(`/api/admin/periods/${id}/open`).expect(200);
    const seven = await person(7); const eight = await person(8);
    const removed = await seven.put('/api/evaluations/draft').send(payload(id, 8)).expect(200);
    await seven.post(`/api/evaluations/${removed.body.evaluation.id}/submit`).expect(200);
    await eight.put('/api/evaluations/draft').send(payload(id, 7)).expect(200);
    const kept = await seven.put('/api/evaluations/draft').send(payload(id, 1)).expect(200);
    const changed = await admin.put(`/api/admin/periods/${id}`).send({ allowSameDepartment: false }).expect(200);
    assert.equal(changed.body.deletedEvaluationCount, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM evaluations WHERE period_id=?').get(id)!.n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM evaluation_scores WHERE evaluation_id=?').get(removed.body.evaluation.id)!.n, 0);
    assert.ok(db.prepare('SELECT id FROM evaluations WHERE id=?').get(kept.body.evaluation.id));
    assert.deepEqual(tasksForUser(db, id, 7).map((task) => task.targetUserId), [1]);
    await seven.put('/api/evaluations/draft').send(payload(id, 8)).expect(403);
    await admin.put(`/api/admin/periods/${id}`).send({ allowSameDepartment: true }).expect(200);
    assert.deepEqual(tasksForUser(db, id, 7).map((task) => task.targetUserId), [1, 8]);
    assert.equal(tasksForUser(db, id, 7).find((task) => task.targetUserId === 8)!.status, 'not_started');
  });

  test('开启时为本期名单自动匹配企业微信并逐人推送，重复开启不重复发送', async () => {
    const created = await cycle({ participantIds: [1, 2] }).expect(201); const id = created.body.period.id;
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wecom_bindings').get()!.n, 0);
    const opened = await admin.post(`/api/admin/periods/${id}/open`).expect(200);
    assert.equal(opened.body.notifications.sent, 2);
    assert.deepEqual(service.opened.map((message) => message.userId).sort(), ['member.1', 'member.2']);
    assert.ok(service.opened.every((message) => message.periodId === id && message.remaining === 1));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wecom_bindings').get()!.n, 2);
    await admin.post(`/api/admin/periods/${id}/open`).expect(409);
    await admin.post(`/api/admin/periods/${id}/notifications/retry`).expect(200);
    assert.equal(service.opened.length, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wecom_notifications WHERE period_id=?').get(id)!.n, 2);
  });
  test('管理员通知开关控制开启通知、重试与企业微信催办，站内提醒保留且重开不补发旧通知', async () => {
    assert.deepEqual((await admin.get('/api/admin/settings/notifications').expect(200)).body, { wecomNotificationsEnabled: true, wecomConfigured: true });
    await request(app).get('/api/admin/settings/notifications').expect(401);
    const evaluator = await person(1);
    await evaluator.put('/api/admin/settings/notifications').send({ wecomNotificationsEnabled: false }).expect(403);
    await evaluator.get('/api/admin/settings/notifications').expect(403);
    for (const value of ['false', 0, null]) await admin.put('/api/admin/settings/notifications').send({ wecomNotificationsEnabled: value }).expect(400);
    await admin.put('/api/admin/settings/notifications').send({ wecomNotificationsEnabled: false }).expect(200);
    const first = await cycle({ participantIds: [1, 2] }).expect(201); const firstId = first.body.period.id;
    const opened = await admin.post(`/api/admin/periods/${firstId}/open`).expect(200);
    assert.equal(opened.body.period.status, 'open'); assert.equal(opened.body.notificationsEnabled, false);
    assert.equal(opened.body.notifications.cancelled, 2); assert.equal(service.opened.length, 0);
    await admin.post(`/api/admin/periods/${firstId}/notifications/retry`).expect(409);
    const reminder = await admin.post(`/api/admin/progress/users/1/remind?periodId=${firstId}`).expect(201);
    assert.equal(reminder.body.wecom.status, 'disabled'); assert.match(reminder.body.wecom.message, /开关已关闭/);
    assert.equal(service.sent.length, 0); assert.equal(db.prepare('SELECT count(*) AS n FROM reminders').get()!.n, 1);
    await admin.put('/api/admin/settings/notifications').send({ wecomNotificationsEnabled: true }).expect(200);
    await dispatchPeriodNotices(db, service); await admin.post(`/api/admin/periods/${firstId}/notifications/retry`).expect(200);
    assert.equal(service.opened.length, 0);
    const second = await cycle({ participantIds: [1, 2] }).expect(201);
    await admin.post(`/api/admin/periods/${second.body.period.id}/open`).expect(200); assert.equal(service.opened.length, 2);
    await admin.post(`/api/admin/progress/users/1/remind?periodId=${firstId}`).expect(201); assert.equal(service.sent.length, 1);
  });
  test('关闭后取消待发送队列，账号查询尚未完成时反复开关也不会发送已经取消的通知', async () => {
    const first = await cycle({ participantIds: [1, 2] }).expect(201); const id = first.body.period.id;
    db.prepare("UPDATE periods SET status='open' WHERE id=?").run(id); queuePeriodNotices(db, id, true);
    let release!: () => void; let entered!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; }); const waiting = new Promise<void>((resolve) => { entered = resolve; });
    const lookup = service.userIdByMobile.bind(service);
    service.userIdByMobile = async (mobile) => { entered(); await gate; return lookup(mobile); };
    const work = dispatchPeriodNotices(db, service, id); await waiting;
    try {
      const closed = await admin.put('/api/admin/settings/notifications').send({ wecomNotificationsEnabled: false }).expect(200);
      assert.equal(closed.body.cancelled, 2);
      await admin.put('/api/admin/settings/notifications').send({ wecomNotificationsEnabled: true }).expect(200);
    } finally { release(); await work; }
    await dispatchPeriodNotices(db, service, id);
    assert.equal(service.opened.length, 0); assert.equal(notificationSummary(db, id).cancelled, 2);
    const records = await admin.get(`/api/admin/periods/${id}/notifications`).expect(200);
    assert.ok(records.body.items.every((item: { error: string }) => item.error.includes('关闭企业微信通知')));
  });
  test('通知开关保存在数据库中，服务重启后仍保持关闭', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'cadre-notice-setting-')); let saved: DatabaseSync | undefined;
    try {
      saved = openDatabase(join(folder, 'test.db'));
      const fixture = createApp({ db: saved, wecom: service, serveStatic: false, secureCookies: false });
      const agent = request.agent(fixture); await agent.post('/api/auth/login/password').send({ phone: ADMIN_PHONE, password: ADMIN_PASSWORD }).expect(200);
      await agent.put('/api/admin/settings/notifications').send({ wecomNotificationsEnabled: false }).expect(200);
      saved.close(); saved = openDatabase(join(folder, 'test.db'));
      assert.equal(wecomNotificationsEnabled(saved), false);
      queuePeriodNotices(saved, 1, true); await dispatchPeriodNotices(saved, service, 1);
      assert.equal(notificationSummary(saved, 1).cancelled, 33); assert.equal(service.opened.length, 0);
    } finally { saved?.close(); rmSync(folder, { recursive: true, force: true }); }
  });
  test('通知失败不回滚已开启周期，未匹配者明确提示；修正后仅重试未送达人员', async () => {
    const created = await cycle({ participantIds: [1, 2] }).expect(201); const id = created.body.period.id;
    service.mobileUsers.delete(roster[1][2]); service.openedError = new HttpError(502, '企业微信暂时不可用');
    const opened = await admin.post(`/api/admin/periods/${id}/open`).expect(200);
    assert.equal(opened.body.period.status, 'open'); assert.equal(opened.body.notifications.failed, 1); assert.equal(opened.body.notifications.unbound, 1);
    await resolveWecomAccount(db, service, 2);
    assert.equal(service.lookups.filter((phone) => phone === roster[1][2]).length, 1);
    await dispatchPeriodNotices(db, service, id);
    assert.equal(db.prepare("SELECT attempts FROM wecom_notifications WHERE period_id=? AND user_id=1").get(id)!.attempts, 1);
    for (let attempt = 0; attempt < 2; attempt++) {
      db.prepare("UPDATE wecom_notifications SET available_at='2000-01-01T00:00:00.000Z' WHERE period_id=? AND status='failed'").run(id);
      await dispatchPeriodNotices(db, service, id);
    }
    db.prepare("UPDATE wecom_notifications SET status='sending',updated_at='2000-01-01T00:00:00.000Z' WHERE period_id=? AND user_id=1").run(id);
    await dispatchPeriodNotices(db, service, id);
    const exhausted = db.prepare('SELECT attempts,status FROM wecom_notifications WHERE period_id=? AND user_id=1').get(id)!;
    assert.equal(exhausted.attempts, 3); assert.equal(exhausted.status, 'failed');
    const detail = await admin.get(`/api/admin/periods/${id}/notifications`).expect(200); assert.equal(detail.body.items.length, 2);
    service.mobileUsers.set(roster[1][2], 'member.2'); service.openedError = undefined;
    const retried = await admin.post(`/api/admin/periods/${id}/notifications/retry`).expect(200);
    assert.equal(retried.body.notifications.sent, 2); assert.equal(service.opened.length, 2);
    await admin.post(`/api/admin/periods/${id}/notifications/retry`).expect(200); assert.equal(service.opened.length, 2);
  });
  test('草稿与关闭周期不会发消息，停止企业微信时仍可开启并查看未发送状态', async () => {
    const disabled = createApp({ db, wecom: false, serveStatic: false, secureCookies: false });
    const agent = request.agent(disabled); await agent.post('/api/auth/login/password').send({ phone: ADMIN_PHONE, password: ADMIN_PASSWORD }).expect(200);
    const created = await cycle({ participantIds: [1, 2] }).expect(201); const id = created.body.period.id;
    assert.equal(service.opened.length, 0);
    const opened = await agent.post(`/api/admin/periods/${id}/open`).expect(200);
    assert.equal(opened.body.notifications.disabled, 2);
    await agent.post(`/api/admin/periods/${id}/close`).expect(200);
    db.prepare("UPDATE wecom_notifications SET status='pending'").run();
    await dispatchPeriodNotices(db, service, id); assert.equal(service.opened.length, 0); assert.equal(notificationSummary(db, id).cancelled, 2);
    await admin.post(`/api/admin/periods/${id}/notifications/retry`).expect(409);
  });
  test('提交开启状态后进程中断，重启仍能恢复待发送通知且不会修改本期名单', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'cadre-notice-restart-')); let saved: DatabaseSync | undefined;
    try {
      saved = openDatabase(join(folder, 'test.db'));
      transaction(saved, () => { queuePeriodNotices(saved!, 1, true); });
      saved.close(); saved = openDatabase(join(folder, 'test.db'));
      assert.equal(periodParticipants(saved, 1).length, 33);
      await Promise.all([dispatchPeriodNotices(saved, service, 1), dispatchPeriodNotices(saved, service, 1)]);
      assert.equal(notificationSummary(saved, 1).sent, 33);
      assert.equal(service.opened.length, 33);
      await dispatchPeriodNotices(saved, service, 1); assert.equal(service.opened.length, 33);
    } finally { saved?.close(); rmSync(folder, { recursive: true, force: true }); }
  });
});
