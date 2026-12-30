import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import type { Express } from 'express';
import ExcelJS from 'exceljs';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { listEvaluationGroups, tasksForUser } from '../src/domain.js';
import { ADMIN_PASSWORD, ADMIN_PHONE, DEFAULT_INITIAL_PASSWORD, INITIAL_PASSWORD, roster } from '../src/seed.js';

const codes = ['response', 'closure', 'information', 'dispute', 'management'];
const fullScores = (level = 'excellent') => codes.map((itemCode) => ({ itemCode, level, comment: `${itemCode}具体说明` }));
const basePayload = (targetUserId: number) => ({
  periodId: 1, targetUserId, scores: fullScores(), reason: '',
  positive: '主动同步项目风险', improvement: '继续缩短反馈时间', suggestion: '保持现有沟通机制',
});
const doubleGroups = new Set([7, 8, 18, 19, 25, 26, 30, 31]);
const generalOffice = new Set([22, 23, 24]);
const expectedTargets = (userId: number) => generalOffice.has(userId) ? 30 : doubleGroups.has(userId) ? 31 : 32;

describe('干部协同评价后端（人员互评）', () => {
  let directory: string;
  let db: DatabaseSync;
  let app: Express;
  let evaluator: ReturnType<typeof request.agent>;
  let admin: ReturnType<typeof request.agent>;
  let evaluationId: number;

  before(async () => {
    directory = mkdtempSync(join(tmpdir(), 'cadre-server-test-'));
    db = openDatabase(join(directory, 'isolated.sqlite'));
    app = createApp({ db, wecom: false, serveStatic: false, secureCookies: false });
    evaluator = request.agent(app);
    await evaluator.post('/api/auth/login/password').send({ phone: roster[0][2], password: INITIAL_PASSWORD }).expect(200);
    admin = request.agent(app);
    await admin.post('/api/auth/login/password').send({ phone: ADMIN_PHONE, password: ADMIN_PASSWORD }).expect(200);
  });

  after(() => { db.close(); rmSync(directory, { recursive: true, force: true }); });

  test('健康检查与精确种子：33人、27互评组、每人32/31/30目标共1042组合', async () => {
    assert.deepEqual((await request(app).get('/api/health').expect(200)).body, { ok: true });
    assert.equal(Number((db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'evaluator'").get() as { count: number }).count), 33);
    assert.equal(Number((db.prepare('SELECT COUNT(*) AS count FROM departments').get() as { count: number }).count), 29);
    const groups = listEvaluationGroups(db);
    assert.equal(groups.length, 27);
    assert.equal(groups.filter((group) => group.leaders.length === 1).length, 22);
    assert.equal(groups.filter((group) => group.leaders.length === 2).length, 4);
    assert.equal(groups.filter((group) => group.leaders.length === 3).length, 1);
    assert.equal(groups.find((group) => group.key === '天瑞公司/商务中心/销售二部')?.leaders.length, 2);
    assert.equal(groups.find((group) => group.key === '天瑞公司/支持中心/人力资源部')?.leaders.length, 2);
    const users = db.prepare("SELECT id, phone, password_hash FROM users WHERE role = 'evaluator' ORDER BY id").all() as unknown as Array<{ id: number; phone: string; password_hash: string }>;
    assert.deepEqual(users.map((user) => user.phone), roster.map((row) => row[2]));
    assert.equal(new Set(users.map((user) => user.password_hash.split('$')[1])).size, 33);
    let combinations = 0;
    for (const user of users) {
      const tasks = tasksForUser(db, 1, user.id);
      assert.equal(tasks.length, expectedTargets(user.id), `用户${user.id}目标数`);
      assert.ok(tasks.every((task) => task.targetUserId !== user.id && task.person.id === task.targetUserId));
      combinations += tasks.length;
    }
    assert.equal(combinations, 1042);
    assert.equal(Number((db.prepare('SELECT COUNT(*) AS count FROM evaluation_items').get() as { count: number }).count), 5);
    const current = await evaluator.get('/api/periods/current').expect(200);
    assert.equal(current.body.period.name, '2026年第4季度');
    assert.deepEqual(current.body.period.scores, { excellent: 3, good: 2, average: 1, poor: 0 });
  });

  test('密码登录、me、HttpOnly会话、改密和退出', async () => {
    await request(app).post('/api/auth/login/password').send({ phone: roster[0][2], password: 'wrong-password' }).expect(401);
    const agent = request.agent(app);
    const login = await agent.post('/api/auth/login/password').send({ phone: roster[32][2], password: INITIAL_PASSWORD }).expect(200);
    assert.equal(login.body.user.name, '李鹏');
    assert.match(login.headers['set-cookie'][0], /HttpOnly/i);
    await agent.get('/api/me').expect(200).expect((response) => assert.equal(response.body.user.phone, roster[32][2]));
    await agent.post('/api/me/password').send({ currentPassword: INITIAL_PASSWORD, newPassword: 'NewTr@123456' }).expect(200);
    await agent.post('/api/auth/logout').expect(200);
    await agent.get('/api/me').expect(401);
    await request(app).post('/api/auth/login/password').send({ phone: roster[32][2], password: INITIAL_PASSWORD }).expect(401);
    await request(app).post('/api/auth/login/password').send({ phone: roster[32][2], password: 'NewTr@123456' }).expect(200);
  });

  test('短信验证码登录接口已移除', async () => {
    await request(app).post('/api/auth/code/send').send({ phone: roster[1][2] }).expect(404);
    await request(app).post('/api/auth/login/code').send({ phone: roster[1][2], code: '123456' }).expect(404);
    await request(app).post('/api/auth/login/password').send({ phone: roster[1][2], password: 'wrong-password' }).expect(401);
  });

  test('未登录与普通用户管理权限拦截', async () => {
    await request(app).get('/api/evaluation-tasks').expect(401);
    await evaluator.get('/api/admin/dashboard').expect(403);
  });

  test('评价进度催办提醒：仅开放周期未完成人员可催办，评价人可接收并确认', async () => {
    const me = await evaluator.get('/api/me').expect(200);
    const userId = Number(me.body.user.id);
    const current = await evaluator.get('/api/periods/current').expect(200);
    const periodId = Number(current.body.period.id);
    const sent = await admin.post(`/api/admin/progress/users/${userId}/remind?periodId=${periodId}`).expect(201);
    assert.equal(sent.body.reminder.remaining, expectedTargets(userId));
    assert.equal(sent.body.reminder.periodId, periodId);
    const progress = await admin.get(`/api/admin/progress?periodId=${periodId}&view=people&search=${me.body.user.phone}`).expect(200);
    assert.equal(progress.body.items[0].remindCount, 1);
    assert.ok(progress.body.items[0].lastRemindedAt);
    const mine = await evaluator.get('/api/reminders/mine').expect(200);
    assert.equal(mine.body.items.length, 1);
    assert.equal(mine.body.items[0].remaining, expectedTargets(userId));
    assert.equal(mine.body.items[0].periodName, current.body.period.name);
    // 重复催办只保留最新一条未读提醒
    await admin.post(`/api/admin/progress/users/${userId}/remind?periodId=${periodId}`).expect(201);
    const again = await evaluator.get('/api/reminders/mine').expect(200);
    assert.equal(again.body.items.length, 1);
    const reminderId = Number(again.body.items[0].id);
    // 其他评价人无权确认该提醒
    const other = request.agent(app);
    await other.post('/api/auth/login/password').send({ phone: roster[1][2], password: INITIAL_PASSWORD }).expect(200);
    await other.post(`/api/reminders/${reminderId}/read`).expect(403);
    await evaluator.post(`/api/reminders/${reminderId}/read`).expect(200);
    assert.equal((await evaluator.get('/api/reminders/mine').expect(200)).body.items.length, 0);
    // 已关闭或草稿周期不能催办
    const periods = await admin.get('/api/admin/periods').expect(200);
    const closed = periods.body.items.find((period: { status: string }) => period.status !== 'open');
    if (closed) await admin.post(`/api/admin/progress/users/${userId}/remind?periodId=${closed.id}`).expect(409);
    const audit = await admin.get('/api/admin/audit-logs').expect(200);
    assert.ok(audit.body.items.some((row: { action: string }) => row.action === '催办评价'));
  });

  test('本人及同组双人均禁止，缺项人员草稿可保存且他人不可读取', async () => {
    await evaluator.put('/api/evaluations/draft').send(basePayload(1)).expect(403);
    const sameGroupAgent = request.agent(app);
    await sameGroupAgent.post('/api/auth/login/password').send({ phone: roster[6][2], password: INITIAL_PASSWORD }).expect(200);
    await sameGroupAgent.put('/api/evaluations/draft').send(basePayload(8)).expect(403);
    const draft = { ...basePayload(2), scores: [{ itemCode: 'response', level: 'good', comment: '已有回复' }], reason: '暂存' };
    const saved = await evaluator.put('/api/evaluations/draft').send(draft).expect(200);
    evaluationId = saved.body.evaluation.id;
    assert.equal(saved.body.evaluation.status, 'draft');
    assert.equal(saved.body.evaluation.targetUserId, 2);
    assert.equal(saved.body.evaluation.person.name, '王峰');
    assert.equal(saved.body.evaluation.scores.length, 5);
    assert.equal(saved.body.evaluation.scores[0].score, 2);
    assert.equal(saved.body.evaluation.scores[1].score, null);
    const other = request.agent(app);
    await other.post('/api/auth/login/password').send({ phone: roster[2][2], password: INITIAL_PASSWORD }).expect(200);
    await other.get(`/api/evaluations/${evaluationId}`).expect(403);
    await admin.get(`/api/evaluations/${evaluationId}`).expect(200);
    const tasks = await evaluator.get('/api/evaluation-tasks?periodId=1').expect(200);
    assert.equal(tasks.body.items.length, 32); assert.equal(tasks.body.summary.draft, 1);
    assert.equal(tasks.body.items[0].person.id, tasks.body.items[0].targetUserId);
  });

  test('缺项不可提交，优秀/较差说明必填，无总评选理由可提交，重复提交锁定', async () => {
    await evaluator.post(`/api/evaluations/${evaluationId}/submit`).expect(400);
    const excellentWithoutDetail = fullScores().map((score, index) => index === 0 ? { ...score, comment: '  ' } : score);
    await evaluator.put('/api/evaluations/draft').send({ ...basePayload(2), scores: excellentWithoutDetail }).expect(200);
    const excellentMissing = await evaluator.post(`/api/evaluations/${evaluationId}/submit`).expect(400);
    assert.match(excellentMissing.body.error, /优秀或较差/);
    const poorWithoutDetail = fullScores('poor').map((score, index) => index === 4 ? { ...score, comment: '' } : score);
    await evaluator.put('/api/evaluations/draft').send({ ...basePayload(2), scores: poorWithoutDetail }).expect(200);
    await evaluator.post(`/api/evaluations/${evaluationId}/submit`).expect(400);
    const nineCharacters = fullScores().map((score, index) => index === 0 ? { ...score, comment: '一二三四五六七八九' } : score);
    await evaluator.put('/api/evaluations/draft').send({ ...basePayload(2), scores: nineCharacters }).expect(200);
    const nine = await evaluator.post(`/api/evaluations/${evaluationId}/submit`).expect(400);
    assert.equal(nine.body.error, '选择优秀或较差的项目，具体事项说明不少于10字');
    const tenCharacters = fullScores().map((score, index) => index === 0 ? { ...score, comment: '一 二 三 四 五 六 七 八 九 十' } : score);
    await evaluator.put('/api/evaluations/draft').send({ ...basePayload(2), scores: tenCharacters }).expect(200);
    const submitted = await evaluator.post(`/api/evaluations/${evaluationId}/submit`).expect(200);
    assert.equal(submitted.body.evaluation.status, 'submitted'); assert.equal(submitted.body.evaluation.totalScore, 15);
    assert.equal(submitted.body.evaluation.reason, '');
    await evaluator.post(`/api/evaluations/${evaluationId}/submit`).expect(409);
    await evaluator.put('/api/evaluations/draft').send(basePayload(2)).expect(409);
  });

  test('管理员工作台1042、15/20人员分页、按互评组进度与人员任务详情、退回', async () => {
    const dashboard = await admin.get('/api/admin/dashboard?periodId=1').expect(200);
    assert.deepEqual(dashboard.body.stats, { evaluators: 33, expected: 1042, submitted: 1, draft: 0, notStarted: 1041, completionRate: 0.1 });
    const page20 = await admin.get('/api/admin/progress?periodId=1&view=people&page=1&pageSize=20').expect(200);
    assert.equal(page20.body.items.length, 20); assert.equal(page20.body.total, 33);
    assert.equal(page20.body.items[0].submitted, 1); assert.equal(page20.body.items[0].total, 32);
    const page15 = await admin.get('/api/admin/progress?periodId=1&view=people&page=3&pageSize=15').expect(200);
    assert.equal(page15.body.items.length, 3);
    await admin.get('/api/admin/progress?periodId=1&pageSize=10').expect(400);
    const departments = await admin.get('/api/admin/progress?periodId=1&view=departments&pageSize=20').expect(200);
    assert.equal(departments.body.total, 27);
    const sales = departments.body.items.find((row: { groupPath: string }) => row.groupPath === '天瑞公司/商务中心/销售二部');
    assert.equal(sales.total, 62); // 两名被评人，每人接受其他31人的评价。
    assert.equal(sales.department.id, 0);
    const remainingGroups = await admin.get('/api/admin/progress?periodId=1&view=departments&page=2&pageSize=20').expect(200);
    assert.equal([...departments.body.items, ...remainingGroups.body.items].reduce((sum: number, row: { total: number }) => sum + row.total, 0), dashboard.body.stats.expected);
    const details = await admin.get('/api/admin/progress/users/1?periodId=1').expect(200);
    assert.equal(details.body.items.length, 32); assert.ok(details.body.items.every((item: { targetUserId: number }) => item.targetUserId > 0));
    await admin.post(`/api/admin/evaluations/${evaluationId}/return`).send({ reason: '' }).expect(400);
    const returned = await admin.post(`/api/admin/evaluations/${evaluationId}/return`).send({ reason: '误选目标人员，请修改' }).expect(200);
    assert.equal(returned.body.evaluation.status, 'draft'); assert.equal(returned.body.evaluation.returnReason, '误选目标人员，请修改');
    await evaluator.post(`/api/evaluations/${evaluationId}/submit`).expect(200);
  });

  test('good和average具体事项说明仍为选填', async () => {
    const scores = codes.map((itemCode, index) => ({
      itemCode,
      level: index === 0 ? 'excellent' : index === 1 ? 'poor' : index === 2 || index === 4 ? 'good' : 'average',
      comment: index === 0 || index === 1 ? '事项说明内容有效十个字' : '',
    }));
    const draft = await evaluator.put('/api/evaluations/draft').send({ ...basePayload(3), scores }).expect(200);
    const submitted = await evaluator.post(`/api/evaluations/${draft.body.evaluation.id}/submit`).expect(200);
    assert.equal(submitted.body.evaluation.totalScore, 8);
    assert.equal(submitted.body.evaluation.scores[2].comment, '');
    assert.equal(submitted.body.evaluation.scores[3].comment, '');
  });

  test('评分配置只影响之后开启的周期，历史快照不变', async () => {
    await admin.put('/api/admin/settings/scores').send({ scores: { excellent: 4, good: 3, average: 2, poor: 1 } }).expect(200);
    const old = await evaluator.get(`/api/evaluations/${evaluationId}`).expect(200);
    assert.equal(old.body.evaluation.period.scores.excellent, 3); assert.equal(old.body.evaluation.totalScore, 15);
    const created = await admin.post('/api/admin/periods').send({ year: 2027, quarter: 2, startAt: '2027-04-01', endAt: '2027-06-30' }).expect(201);
    assert.equal(created.body.period.scores.excellent, 4);
  });

  test('发布权限、个人结果与多人互评组匿名均值', async () => {
    const agent2 = request.agent(app); const agent3 = request.agent(app); const agent22 = request.agent(app);
    await agent2.post('/api/auth/login/password').send({ phone: roster[1][2], password: INITIAL_PASSWORD }).expect(200);
    await agent3.post('/api/auth/login/password').send({ phone: roster[2][2], password: INITIAL_PASSWORD }).expect(200);
    await agent22.post('/api/auth/login/password').send({ phone: roster[21][2], password: INITIAL_PASSWORD }).expect(200);
    const first = await agent2.put('/api/evaluations/draft').send(basePayload(1)).expect(200);
    await agent2.post(`/api/evaluations/${first.body.evaluation.id}/submit`).expect(200);
    const second = await agent3.put('/api/evaluations/draft').send({ ...basePayload(1), scores: fullScores('good') }).expect(200);
    await agent3.post(`/api/evaluations/${second.body.evaluation.id}/submit`).expect(200);
    // 总经办组：朱慧铃个人一份15分，侯雨茜一份10分，组均值为12.5。
    const third = await evaluator.put('/api/evaluations/draft').send(basePayload(22)).expect(200);
    await evaluator.post(`/api/evaluations/${third.body.evaluation.id}/submit`).expect(200);
    const fourth = await agent2.put('/api/evaluations/draft').send({ ...basePayload(23), scores: fullScores('good') }).expect(200);
    await agent2.post(`/api/evaluations/${fourth.body.evaluation.id}/submit`).expect(200);
    await evaluator.get('/api/my/department-result?periodId=1').expect(404);
    await evaluator.get('/api/my/person-result?periodId=1').expect(404);
    await admin.post('/api/admin/periods/1/publish-result').send({ publish: true }).expect(409);
    await admin.post('/api/admin/periods/1/close').expect(200);
    await evaluator.get('/api/my/department-result?periodId=1').expect(404);
    await evaluator.put('/api/evaluations/draft').send(basePayload(3)).expect(409);
    await admin.post('/api/admin/periods/1/publish-result').send({ publish: true }).expect(200);
    const ownGroup = await evaluator.get('/api/my/department-result?periodId=1').expect(200);
    const ownPerson = await evaluator.get('/api/my/person-result?periodId=1').expect(200);
    assert.equal(ownGroup.body.scope, 'department'); assert.equal(ownPerson.body.scope, 'person');
    assert.equal(ownGroup.body.averageTotal, 12.5); assert.equal(ownPerson.body.averageTotal, 12.5);
    assert.equal(ownPerson.body.person.id, 1); assert.equal(ownGroup.body.evaluationCount, 2);
    assert.deepEqual(ownPerson.body.items[0].comments, [`${codes[0]}具体说明`]);
    assert.equal('comments' in ownGroup.body.items[0], false);
    assert.ok(ownGroup.body.items.every((item: { average: number }) => item.average === 2.5));
    const generalPerson = await agent22.get('/api/my/person-result?periodId=1').expect(200);
    const generalGroup = await agent22.get('/api/my/department-result?periodId=1').expect(200);
    assert.equal(generalPerson.body.evaluationCount, 1); assert.equal(generalPerson.body.averageTotal, 15);
    assert.equal(generalGroup.body.evaluationCount, 2); assert.equal(generalGroup.body.averageTotal, 12.5);
    assert.equal('details' in generalGroup.body, false);
    const results = await admin.get(`/api/admin/results?periodId=1&groupPath=${encodeURIComponent('天瑞公司/技术中心')}`).expect(200);
    assert.equal(results.body.items[0].averageTotal, 12.5); assert.equal(results.body.items[0].groupPath, '天瑞公司/技术中心');
    const people = await admin.get('/api/admin/person-results?periodId=1&target=梁三龙').expect(200);
    assert.equal(people.body.items.length, 1); assert.equal(people.body.items[0].person.name, '梁三龙');
    assert.equal(people.body.items[0].evaluationCount, 2); assert.equal(people.body.items[0].averageTotal, 12.5);
    const personDetail = await admin.get('/api/admin/person-results/1?periodId=1').expect(200);
    assert.equal(personDetail.body.evaluations.length, 2); assert.equal(personDetail.body.items.length, 5);
    assert.ok(personDetail.body.evaluations.every((evaluation: { targetUserId: number; scores: unknown[] }) =>
      evaluation.targetUserId === 1 && evaluation.scores.length === 5));
    const detail = await admin.get(`/api/admin/results/group?periodId=1&groupPath=${encodeURIComponent('天瑞公司/总经办')}`).expect(200);
    assert.equal(detail.body.items.length, 2); assert.equal(detail.body.group.leaders.length, 3);
    const legacyDetail = await admin.get('/api/admin/results/departments/1?periodId=1').expect(200);
    assert.equal(legacyDetail.body.items.length, 2);
    await admin.post('/api/admin/periods/1/publish-result').send({ publish: false }).expect(200);
    await evaluator.get('/api/my/department-result?periodId=1').expect(404);
    await evaluator.get('/api/my/person-result?periodId=1').expect(404);
  });

  test('评价项库维护与六项自定义周期快照、提交、结果及历史隔离', async () => {
    const anchors = { excellent: '主动担当并整合资源', good: '能够配合推进事项', average: '需要提醒才能推进', poor: '拒绝担当并阻碍推进' };
    const createdItem = await admin.post('/api/admin/evaluation-items').send({
      code: 'ownership', title: '跨部门担当是否到位', shortTitle: '担当协同', prompt: '是否主动整合资源', sortOrder: 6, isActive: true, anchors,
    }).expect(201);
    const itemId = createdItem.body.item.id;
    const updatedItem = await admin.put(`/api/admin/evaluation-items/${itemId}`).send({
      ...createdItem.body.item, title: '跨部门担当与资源整合是否到位', shortTitle: '担当整合', anchors,
    }).expect(200);
    assert.equal(updatedItem.body.item.code, 'ownership'); assert.equal(updatedItem.body.item.shortTitle, '担当整合');
    await admin.put(`/api/admin/evaluation-items/${itemId}`).send({ ...updatedItem.body.item, code: 'changed_code' }).expect(409);
    await admin.put('/api/admin/settings/scores').send({ scores: { excellent: 3, good: 2, average: 1, poor: 0 } }).expect(200);
    const library = await admin.get('/api/admin/evaluation-items').expect(200);
    const customItems = library.body.items.filter((item: { isActive: boolean }) => item.isActive)
      .map(({ isActive: _isActive, ...item }: { isActive: boolean }) => item);
    assert.equal(customItems.length, 6);
    const createdPeriod = await admin.post('/api/admin/periods').send({
      year: 2027, quarter: 3, name: '六项自定义评价周期', startAt: '2027-07-01T00:00:00.000Z', endAt: '2027-09-30T23:59:59.000Z', items: customItems,
    }).expect(201);
    const periodId = createdPeriod.body.period.id;
    assert.equal(createdPeriod.body.period.status, 'draft'); assert.equal(createdPeriod.body.items.length, 6);
    customItems[0] = { ...customItems[0], title: '本周期定制后的响应评价标题' };
    const configured = await admin.put(`/api/admin/periods/${periodId}/items`).send({ items: customItems }).expect(200);
    assert.equal(configured.body.items[0].title, '本周期定制后的响应评价标题');
    // 开启前把库改为七项并再次修改第六项，周期快照仍须保持六项和定制标题。
    await admin.put(`/api/admin/evaluation-items/${itemId}`).send({ ...updatedItem.body.item, title: '库中后续修改不应覆盖周期' }).expect(200);
    const extra = await admin.post('/api/admin/evaluation-items').send({
      code: 'additional', title: '后续新增评价项', shortTitle: '后续项', prompt: '', sortOrder: 7, isActive: true, anchors,
    }).expect(201);
    const opened = await admin.post(`/api/admin/periods/${periodId}/open`).expect(200);
    assert.equal(opened.body.items.length, 6); assert.equal(opened.body.items[0].title, '本周期定制后的响应评价标题');
    assert.equal(opened.body.items.some((item: { code: string }) => item.code === 'additional'), false);
    await admin.put(`/api/admin/periods/${periodId}/items`).send({ items: customItems }).expect(409);
    const scores = customItems.map((item: { code: string }) => ({ itemCode: item.code, level: 'excellent', comment: `${item.code}优秀事项说明` }));
    const draft = await evaluator.put('/api/evaluations/draft').send({
      ...basePayload(2), periodId, targetUserId: 2, scores, reason: '',
    }).expect(200);
    assert.equal(draft.body.evaluation.scores.length, 6);
    const submitted = await evaluator.post(`/api/evaluations/${draft.body.evaluation.id}/submit`).expect(200);
    assert.equal(submitted.body.evaluation.totalScore, 18); assert.equal(submitted.body.evaluation.scores.length, 6);
    const historical = await evaluator.get(`/api/evaluations/${evaluationId}`).expect(200);
    assert.equal(historical.body.evaluation.scores.length, 5); assert.equal(historical.body.evaluation.totalScore, 15);
    const historicalResult = await admin.get(`/api/admin/results?periodId=1&groupPath=${encodeURIComponent('天瑞公司/技术中心')}`).expect(200);
    assert.equal(historicalResult.body.items[0].averageTotal, 12.5); assert.equal(historicalResult.body.items[0].items.length, 5);
    await admin.post(`/api/admin/periods/${periodId}/close`).expect(200);
    await admin.post(`/api/admin/periods/${periodId}/publish-result`).send({ publish: true }).expect(200);
    const targetAgent = request.agent(app);
    await targetAgent.post('/api/auth/login/password').send({ phone: roster[1][2], password: INITIAL_PASSWORD }).expect(200);
    const personResult = await targetAgent.get(`/api/my/person-result?periodId=${periodId}`).expect(200);
    assert.equal(personResult.body.averageTotal, 18); assert.equal(personResult.body.maxTotal, 18); assert.equal(personResult.body.items.length, 6);
    assert.deepEqual(personResult.body.items[0].comments, [`${customItems[0].code}优秀事项说明`]);
    await admin.put(`/api/admin/evaluation-items/${extra.body.item.id}`).send({ ...extra.body.item, isActive: false }).expect(200);
    const finalLibrary = await admin.get('/api/admin/evaluation-items').expect(200);
    assert.equal(finalLibrary.body.items.length, 7);
    assert.equal(finalLibrary.body.items.find((item: { code: string }) => item.code === 'additional').isActive, false);
  });

  test('多个开放周期并行、最近截止默认、独立任务提交及草稿整体编辑', async () => {
    const laterDraft = await admin.post('/api/admin/periods').send({
      year: 2027, quarter: 4, name: '待修改的较晚周期', startAt: '2027-10-01T00:00:00.000Z', endAt: '2027-12-31T23:59:59.000Z',
    }).expect(201);
    const earlierDraft = await admin.post('/api/admin/periods').send({
      year: 2028, quarter: 1, name: '较早截止周期', startAt: '2028-01-01T00:00:00.000Z', endAt: '2028-03-31T23:59:59.000Z',
    }).expect(201);
    const laterId = laterDraft.body.period.id; const earlierId = earlierDraft.body.period.id;
    const sameSlot = await admin.put(`/api/admin/periods/${laterId}`).send({ year: 2028, quarter: 1 }).expect(200);
    assert.equal(sameSlot.body.period.year, 2028); assert.equal(sameSlot.body.period.quarter, 1);
    const editedItems = laterDraft.body.items.map((item: { title: string }, index: number) => index === 0 ? { ...item, title: '多周期A定制标题' } : item);
    const edited = await admin.put(`/api/admin/periods/${laterId}`).send({
      name: '已编辑的较晚开放周期', year: 2028, quarter: 2, startAt: '2028-04-01T00:00:00.000Z', endAt: '2028-06-30T23:59:59.000Z', items: editedItems,
    }).expect(200);
    assert.equal(edited.body.period.name, '已编辑的较晚开放周期'); assert.equal(edited.body.period.year, 2028);
    assert.equal(edited.body.period.quarter, 2); assert.equal(edited.body.items[0].title, '多周期A定制标题');
    await admin.post(`/api/admin/periods/${earlierId}/open`).expect(200);
    await admin.post(`/api/admin/periods/${laterId}/open`).expect(200);
    assert.equal(Number((db.prepare("SELECT COUNT(*) AS count FROM periods WHERE status = 'open'").get() as { count: number }).count), 2);
    const current = await evaluator.get('/api/periods/current').expect(200);
    assert.equal(current.body.period.id, earlierId, '默认选择最近截止的开放周期');
    const visible = await evaluator.get('/api/periods').expect(200);
    assert.ok(visible.body.items.every((period: { status: string }) => period.status === 'open' || period.status === 'closed'));
    assert.equal(visible.body.items[0].id, earlierId);
    assert.equal(visible.body.items.some((period: { id: number }) => period.id === 2 || period.id === 3), false, '草稿周期不可泄露');
    const earlierTasks = await evaluator.get(`/api/evaluation-tasks?periodId=${earlierId}`).expect(200);
    const laterTasks = await evaluator.get(`/api/evaluation-tasks?periodId=${laterId}`).expect(200);
    assert.equal(earlierTasks.body.items.length, 32); assert.equal(laterTasks.body.items.length, 32);
    assert.equal(earlierTasks.body.summary.submitted, 0); assert.equal(laterTasks.body.summary.submitted, 0);
    const submitFor = async (periodId: number) => {
      const snapshot = await admin.get(`/api/admin/periods/${periodId}/items`).expect(200);
      const scores = snapshot.body.items.map((item: { code: string }) => ({ itemCode: item.code, level: 'excellent', comment: '多周期优秀具体事项说明' }));
      const draft = await evaluator.put('/api/evaluations/draft').send({ ...basePayload(2), periodId, scores }).expect(200);
      return evaluator.post(`/api/evaluations/${draft.body.evaluation.id}/submit`).expect(200);
    };
    const earlierEvaluation = await submitFor(earlierId); const laterEvaluation = await submitFor(laterId);
    assert.equal(earlierEvaluation.body.evaluation.periodId, earlierId); assert.equal(laterEvaluation.body.evaluation.periodId, laterId);
    assert.notEqual(earlierEvaluation.body.evaluation.id, laterEvaluation.body.evaluation.id);
    assert.equal(earlierEvaluation.body.evaluation.totalScore, 18); assert.equal(laterEvaluation.body.evaluation.totalScore, 18);
    const earlierAfter = await evaluator.get(`/api/evaluation-tasks?periodId=${earlierId}`).expect(200);
    const laterAfter = await evaluator.get(`/api/evaluation-tasks?periodId=${laterId}`).expect(200);
    assert.equal(earlierAfter.body.summary.submitted, 1); assert.equal(laterAfter.body.summary.submitted, 1);
    await admin.put(`/api/admin/periods/${laterId}`).send({ name: '开放后仍可修改' }).expect(200);
    await admin.put(`/api/admin/periods/${laterId}`).send({ items: editedItems }).expect(409);
    await admin.put(`/api/admin/periods/${laterId}/items`).send({ items: editedItems }).expect(409);
  });

  test('周期名称仅在年度和季度均相同时判重', async () => {
    const createPeriod = (body: Record<string, unknown>) => admin.post('/api/admin/periods').send({
      startAt: '2035-01-01T00:00:00.000Z', endAt: '2037-12-31T23:59:59.000Z', ...body,
    });
    const first = await createPeriod({ year: 2035, quarter: 2, name: '同季度并行周期' }).expect(201);
    assert.equal(first.body.period.year, 2035); assert.equal(first.body.period.quarter, 2);
    const second = await createPeriod({ year: 2035, quarter: 2, name: '同季度另一周期' }).expect(201);
    assert.equal(second.body.period.year, 2035); assert.equal(second.body.period.quarter, 2);
    const conflict = await createPeriod({ year: 2035, quarter: 2, name: ' 同季度并行周期 ' }).expect(409);
    assert.equal(conflict.body.error, '周期名称与历史周期冲突');
    await createPeriod({ year: 2036, quarter: 2, name: '同季度并行周期' }).expect(201);
    await createPeriod({ year: 2035, quarter: 3, name: '同季度并行周期' }).expect(201);
    const updateConflict = await admin.put(`/api/admin/periods/${second.body.period.id}`)
      .send({ year: 2035, quarter: 2, name: '同季度并行周期' }).expect(409);
    assert.equal(updateConflict.body.error, '周期名称与历史周期冲突');
    const renamed = await admin.put(`/api/admin/periods/${second.body.period.id}`)
      .send({ year: 2035, quarter: 2, name: '同季度改名周期' }).expect(200);
    assert.equal(renamed.body.period.name, '同季度改名周期');
    assert.equal(renamed.body.period.year, 2035); assert.equal(renamed.body.period.quarter, 2);
    const openCandidate = await createPeriod({ year: 2037, quarter: 1, name: '开启时冲突周期' }).expect(201);
    const openCandidateId = openCandidate.body.period.id;
    db.prepare(`INSERT INTO periods (name, year, quarter, start_at, end_at, status, allow_same_department, scores_json, items_json, created_at, updated_at)
      SELECT name, year, quarter, start_at, end_at, 'closed', allow_same_department, scores_json, items_json, created_at, updated_at
      FROM periods WHERE id = ?`).run(openCandidateId);
    const duplicateId = Number((db.prepare('SELECT MAX(id) AS id FROM periods').get() as { id: number }).id);
    const openConflict = await admin.post(`/api/admin/periods/${openCandidateId}/open`).expect(409);
    assert.equal(openConflict.body.error, '周期名称与历史周期冲突');
    await admin.delete(`/api/admin/periods/${duplicateId}`).expect(200);
    await admin.post(`/api/admin/periods/${openCandidateId}/open`).expect(200);
  });

  test('CSV逐行校验、Excel五工作表导出与审计记录', async () => {
    const invalid = '姓名,手机号,部门全路径,岗位\n测试,123,不存在,经理';
    const invalidResponse = await admin.post('/api/admin/users/import').set('Content-Type', 'text/csv').send(invalid).expect(400);
    assert.ok(invalidResponse.body.errors.length >= 1); assert.equal(invalidResponse.body.errors[0].row, 2);
    const valid = '姓名,手机号,部门全路径,岗位\n测试人员,13900000001,天瑞公司/技术中心,工程师';
    await admin.post('/api/admin/users/import').set('Content-Type', 'text/csv').send(valid).expect(201).expect((response) => assert.equal(response.body.imported, 1));
    // CSV 未填初始密码时使用默认初始密码 Tr123456#
    await request(app).post('/api/auth/login/password').send({ phone: '13900000001', password: DEFAULT_INITIAL_PASSWORD }).expect(200);
    const exported = await admin.get('/api/admin/results/export?periodId=1').expect(200).buffer().parse((res, callback) => {
      const chunks: Buffer[] = []; res.on('data', (chunk) => chunks.push(chunk)); res.on('end', () => callback(null, Buffer.concat(chunks)));
    });
    assert.match(exported.headers['content-type'], /spreadsheetml/); assert.equal((exported.body as Buffer).subarray(0, 2).toString(), 'PK');
    const workbook = new ExcelJS.Workbook(); await workbook.xlsx.load(exported.body as Buffer);
    assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['评价明细', '个人汇总', '部门汇总', '评价人汇总', '评价人矩阵']);
    const detail = workbook.getWorksheet('评价明细')!;
    assert.equal(detail.getRow(1).getCell(1).value, '序号'); assert.equal(detail.getRow(1).getCell(27).value, '提交时间');
    assert.equal(detail.getRow(1).getCell(8).value, '协同需求响应-等级'); assert.equal(detail.getRow(1).getCell(23).value, '单表合计(0-15)');
    const personSheet = workbook.getWorksheet('个人汇总')!;
    assert.equal(personSheet.getRow(1).getCell(1).value, '被评价部门'); assert.equal(personSheet.getRow(1).getCell(12).value, '内部管理均分');
    const departmentSheet = workbook.getWorksheet('部门汇总')!;
    assert.equal(departmentSheet.rowCount - 1, 29); assert.equal(departmentSheet.getRow(1).getCell(11).value, '内部管理均分');
    const evaluatorSheet = workbook.getWorksheet('评价人汇总')!;
    assert.equal(evaluatorSheet.getRow(1).getCell(6).value, '本人给分平均');
    const matrixSheet = workbook.getWorksheet('评价人矩阵')!;
    assert.equal(matrixSheet.getRow(1).getCell(1).value, '评价人');
    // 表头样式：宋体14加粗、灰底、细边框
    const headerCell = detail.getCell('A1');
    assert.equal(headerCell.font?.name, '宋体'); assert.equal(headerCell.font?.size, 14); assert.equal(headerCell.font?.bold, true);
    assert.equal((headerCell.fill as { fgColor?: { argb?: string } }).fgColor?.argb, 'FFC0C0C0');
    assert.equal(headerCell.border?.top?.style, 'thin');
    const audit = await admin.get('/api/admin/audit-logs').expect(200);
    assert.ok(audit.body.items.some((row: { action: string }) => row.action === '导出Excel'));
  });

  test('人员、部门、评价项与周期删除及关联数据保护', async () => {
    const anchors = { excellent: '主动担当并整合资源', good: '能够配合推进事项', average: '需要提醒才能推进', poor: '拒绝担当并阻碍推进' };
    // 部门下有人员时禁止删除，人员无评价记录可删除，随后部门可删除
    const createdDept = await admin.post('/api/admin/departments').send({
      name: '删除测试部', company: '测试公司', fullPath: '测试公司/删除测试部', sortOrder: 999, isActive: true,
    }).expect(201);
    const tempDeptId = createdDept.body.department.id;
    const createdUser = await admin.post('/api/admin/users').send({
      name: '待删除人员', phone: '13900008888', departmentId: tempDeptId, position: '测试岗', role: 'evaluator',
    }).expect(201);
    const tempUserId = createdUser.body.user.id;
    const blockedDept = await admin.delete(`/api/admin/departments/${tempDeptId}`).expect(409);
    assert.match(blockedDept.body.error, /仍有 1 名人员/);
    await admin.delete(`/api/admin/users/${tempUserId}`).expect(200);
    assert.equal(db.prepare('SELECT id FROM users WHERE id = ?').get(tempUserId), undefined);
    await admin.delete(`/api/admin/departments/${tempDeptId}`).expect(200);
    assert.equal(db.prepare('SELECT id FROM departments WHERE id = ?').get(tempDeptId), undefined);
    // 有评价记录的人员、当前登录管理员均不可删除
    const evaluatorMe = await evaluator.get('/api/me').expect(200);
    const blockedUser = await admin.delete(`/api/admin/users/${evaluatorMe.body.user.id}`).expect(409);
    assert.match(blockedUser.body.error, /评价记录/);
    const adminMe = await admin.get('/api/me').expect(200);
    await admin.delete(`/api/admin/users/${adminMe.body.user.id}`).expect(409);
    // 评价项删除不影响已有周期快照
    const tempItem = await admin.post('/api/admin/evaluation-items').send({
      code: 'temp_delete_item', title: '待删除评价项', shortTitle: '待删项', prompt: '', sortOrder: 90, isActive: false, anchors,
    }).expect(201);
    const tempItemId = tempItem.body.item.id;
    const periodWithSnapshot = await admin.post('/api/admin/periods').send({
      year: 2031, quarter: 2, name: '评价项删除快照周期', startAt: '2031-04-01T00:00:00.000Z', endAt: '2031-06-30T23:59:59.000Z',
      items: [{ ...tempItem.body.item, id: tempItemId }],
    }).expect(201);
    await admin.delete(`/api/admin/evaluation-items/${tempItemId}`).expect(200);
    assert.equal(db.prepare('SELECT id FROM evaluation_items WHERE id = ?').get(tempItemId), undefined);
    const snapshotAfterDelete = await admin.get(`/api/admin/periods/${periodWithSnapshot.body.period.id}/items`).expect(200);
    assert.equal(snapshotAfterDelete.body.items.length, 1);
    assert.equal(snapshotAfterDelete.body.items[0].code, 'temp_delete_item');
    await admin.delete(`/api/admin/evaluation-items/${tempItemId}`).expect(404);
    assert.equal((await admin.get('/api/admin/evaluation-items').expect(200)).body.items.some((item: { code: string }) => item.code === 'temp_delete_item'), false);
    // 删除周期级联清理评价、评分明细与催办提醒
    const deletePeriod = await admin.post('/api/admin/periods').send({
      year: 2031, quarter: 3, name: '待删除周期', startAt: '2031-07-01T00:00:00.000Z', endAt: '2031-09-30T23:59:59.000Z',
    }).expect(201);
    const deletePeriodId = deletePeriod.body.period.id;
    await admin.post(`/api/admin/periods/${deletePeriodId}/open`).expect(200);
    await admin.post(`/api/admin/progress/users/${evaluatorMe.body.user.id}/remind?periodId=${deletePeriodId}`).expect(201);
    const periodSnapshot = await admin.get(`/api/admin/periods/${deletePeriodId}/items`).expect(200);
    const scores = periodSnapshot.body.items.map((item: { code: string }) => ({ itemCode: item.code, level: 'excellent', comment: `${item.code}删除周期测试说明` }));
    const draft = await evaluator.put('/api/evaluations/draft').send({ ...basePayload(2), periodId: deletePeriodId, scores }).expect(200);
    await evaluator.post(`/api/evaluations/${draft.body.evaluation.id}/submit`).expect(200);
    const deleted = await admin.delete(`/api/admin/periods/${deletePeriodId}`).expect(200);
    assert.equal(deleted.body.deleted.evaluationCount, 1);
    assert.equal(deleted.body.deleted.submittedCount, 1);
    assert.equal(db.prepare('SELECT id FROM periods WHERE id = ?').get(deletePeriodId), undefined);
    assert.equal(Number((db.prepare('SELECT COUNT(*) AS count FROM evaluations WHERE period_id = ?').get(deletePeriodId) as { count: number }).count), 0);
    assert.equal(Number((db.prepare('SELECT COUNT(*) AS count FROM evaluation_scores WHERE evaluation_id = ?').get(draft.body.evaluation.id) as { count: number }).count), 0);
    assert.equal(Number((db.prepare('SELECT COUNT(*) AS count FROM reminders WHERE period_id = ?').get(deletePeriodId) as { count: number }).count), 0);
    await admin.delete(`/api/admin/periods/${deletePeriodId}`).expect(404);
    const audit = await admin.get('/api/admin/audit-logs?pageSize=100').expect(200);
    for (const action of ['删除人员', '删除部门', '删除评价项', '删除周期']) {
      assert.ok(audit.body.items.some((row: { action: string }) => row.action === action), `缺少审计记录：${action}`);
    }
  });

  test('整表评价：一次读取全部被评人，批量保存草稿、逐行校验提交与已提交锁定', async () => {
    const created = await admin.post('/api/admin/periods').send({
      year: 2032, quarter: 1, name: '整表评价测试周期', startAt: '2032-01-01T00:00:00.000Z', endAt: '2032-03-31T23:59:59.000Z',
    }).expect(201);
    const periodId = created.body.period.id;
    await admin.post(`/api/admin/periods/${periodId}/open`).expect(200);
    const snapshot = await admin.get(`/api/admin/periods/${periodId}/items`).expect(200);
    const items = snapshot.body.items as Array<{ code: string }>;
    const agent = request.agent(app);
    await agent.post('/api/auth/login/password').send({ phone: roster[0][2], password: INITIAL_PASSWORD }).expect(200);
    await admin.get(`/api/evaluations/worksheet?periodId=${periodId}`).expect(403);
    const sheet = await agent.get(`/api/evaluations/worksheet?periodId=${periodId}`).expect(200);
    assert.equal(sheet.body.period.id, periodId);
    assert.equal(sheet.body.items.length, items.length);
    assert.equal(sheet.body.rows.length, expectedTargets(1));
    assert.ok(sheet.body.rows.every((row: { status: string; scores: Array<{ level: string | null; comment: string }> }) =>
      row.status === 'not_started' && row.scores.length === items.length &&
      row.scores.every((score) => score.level === null && score.comment === '')));
    const [first, second] = sheet.body.rows as Array<{ targetUserId: number; person: { name: string } }>;
    const fullScoresFor = (comment: string) => items.map((item) => ({ itemCode: item.code, level: 'excellent', comment }));

    // 一次请求保存多行草稿：第一行只填一项，第二行完整；未填行不产生记录。
    const saved = await agent.put('/api/evaluations/worksheet').send({ periodId, rows: [
      { targetUserId: first.targetUserId, scores: [{ itemCode: items[0].code, level: 'good', comment: '已及时回复并给出方案' }], positive: '协同积极', improvement: '', suggestion: '' },
      { targetUserId: second.targetUserId, scores: fullScoresFor('具体事项说明内容足够十个字'), positive: '', improvement: '', suggestion: '' },
    ] }).expect(200);
    const savedFirst = saved.body.rows.find((row: { targetUserId: number }) => row.targetUserId === first.targetUserId);
    const savedSecond = saved.body.rows.find((row: { targetUserId: number }) => row.targetUserId === second.targetUserId);
    assert.equal(savedFirst.status, 'draft');
    assert.equal(savedFirst.evaluationId > 0, true);
    assert.equal(savedFirst.scores[0].level, 'good');
    assert.equal(savedFirst.scores[0].comment, '已及时回复并给出方案');
    assert.equal(savedFirst.scores[1].level, null);
    assert.equal(savedFirst.positive, '协同积极');
    assert.equal(savedSecond.status, 'draft');
    assert.equal(saved.body.rows.filter((row: { status: string }) => row.status === 'draft').length, 2);
    assert.equal(saved.body.rows.filter((row: { status: string }) => row.status === 'not_started').length, expectedTargets(1) - 2);

    // 缺项行提交失败并返回原因，不影响同批次其他行。
    const mixedSubmit = await agent.post('/api/evaluations/worksheet/submit').send({
      periodId,
      rows: [
        { targetUserId: first.targetUserId, scores: [{ itemCode: items[0].code, level: 'excellent', comment: '具体事项说明内容足够十个字' }] },
        { targetUserId: second.targetUserId, scores: fullScoresFor('具体事项说明内容足够十个字') },
      ],
      targetUserIds: [first.targetUserId, second.targetUserId],
    }).expect(200);
    assert.deepEqual(mixedSubmit.body.results.map((result: { targetUserId: number; ok: boolean }) => [result.targetUserId, result.ok]), [[first.targetUserId, false], [second.targetUserId, true]]);
    assert.match(mixedSubmit.body.results[0].error, /完成全部评价项目/);
    const submittedSecond = mixedSubmit.body.rows.find((row: { targetUserId: number }) => row.targetUserId === second.targetUserId);
    assert.equal(submittedSecond.status, 'submitted');
    assert.equal(submittedSecond.totalScore, items.length * 3);
    assert.ok(submittedSecond.submittedAt);

    // 优秀/较差缺少不少于10字的具体事项说明时不能提交。
    const shortDetail = await agent.post('/api/evaluations/worksheet/submit').send({
      periodId,
      rows: [{ targetUserId: first.targetUserId, scores: items.map((item, index) => ({ itemCode: item.code, level: index === 0 ? 'excellent' : 'good', comment: '太短' })) }],
      targetUserIds: [first.targetUserId],
    }).expect(200);
    assert.equal(shortDetail.body.results[0].ok, false);
    assert.match(shortDetail.body.results[0].error, /优秀或较差/);
    // 失败后整行内容仍作为草稿保留（评分已写入，说明保留原文）。
    const afterFailed = shortDetail.body.rows.find((row: { targetUserId: number }) => row.targetUserId === first.targetUserId);
    assert.equal(afterFailed.status, 'draft');
    assert.equal(afterFailed.scores[0].level, 'excellent');

    // 已提交行不能再通过整表保存或再次提交修改。
    await agent.put('/api/evaluations/worksheet').send({ periodId, rows: [
      { targetUserId: second.targetUserId, scores: fullScoresFor('再次修改已提交内容说明十个字') },
    ] }).expect(409);
    const retrySubmitted = await agent.post('/api/evaluations/worksheet/submit').send({
      periodId, rows: [{ targetUserId: second.targetUserId, scores: fullScoresFor('再次修改已提交内容说明十个字') }], targetUserIds: [second.targetUserId],
    }).expect(200);
    assert.equal(retrySubmitted.body.results[0].ok, false);
    assert.match(retrySubmitted.body.results[0].error, /已提交/);

    // 只能提交任务列表内的人员（本人不在列表内），重复人员 ID 整表保存返回 400。
    await agent.put('/api/evaluations/worksheet').send({ periodId, rows: [
      { targetUserId: 1, scores: fullScoresFor('试图评价本人说明十个字内容') },
    ] }).expect(403);
    await agent.put('/api/evaluations/worksheet').send({ periodId, rows: [
      { targetUserId: first.targetUserId, scores: fullScoresFor('重复测试说明十个字内容') },
      { targetUserId: first.targetUserId, scores: fullScoresFor('重复测试说明十个字内容') },
    ] }).expect(400);
    const forbiddenSubmit = await agent.post('/api/evaluations/worksheet/submit').send({
      periodId, targetUserIds: [1],
    }).expect(200);
    assert.equal(forbiddenSubmit.body.results[0].ok, false);
    assert.match(forbiddenSubmit.body.results[0].error, /任务列表/);

    // 周期关闭后整表保存与提交均被拒绝。
    await admin.post(`/api/admin/periods/${periodId}/close`).expect(200);
    await agent.put('/api/evaluations/worksheet').send({ periodId, rows: [
      { targetUserId: first.targetUserId, scores: fullScoresFor('关闭后保存测试说明十个字') },
    ] }).expect(409);
    await agent.post('/api/evaluations/worksheet/submit').send({ periodId, targetUserIds: [first.targetUserId] }).expect(409);
  });

  test('停用人员自动排在人员列表最后，新增部门排序默认顺延', async () => {
    const before = await admin.get('/api/admin/departments').expect(200);
    const maxSort = Math.max(...(before.body.items as Array<{ sortOrder: number }>).map((item) => item.sortOrder));
    const createdDept = await admin.post('/api/admin/departments').send({
      name: '排序顺延测试部', company: '测试公司', fullPath: '测试公司/排序顺延测试部', isActive: true,
    }).expect(201);
    assert.equal(createdDept.body.department.sortOrder, maxSort + 1);
    const createdUser = await admin.post('/api/admin/users').send({
      name: '停用排序测试', phone: '13900007777', departmentId: createdDept.body.department.id, position: '测试岗', role: 'evaluator', isActive: true,
    }).expect(201);
    await admin.put(`/api/admin/users/${createdUser.body.user.id}`).send({ isActive: false }).expect(200);
    const list = await admin.get('/api/admin/users').expect(200);
    const items = list.body.items as Array<{ id: number; isActive: boolean; inGroup?: boolean }>;
    assert.equal(items[items.length - 1].id, createdUser.body.user.id);
    assert.equal(items.find((item) => item.id === createdUser.body.user.id)?.inGroup, false);
    const firstInactive = items.findIndex((item) => !item.isActive);
    assert.ok(firstInactive >= 0 && items.slice(firstInactive).every((item) => !item.isActive));
    await admin.delete(`/api/admin/users/${createdUser.body.user.id}`).expect(200);
    await admin.delete(`/api/admin/departments/${createdDept.body.department.id}`).expect(200);
  });
});
