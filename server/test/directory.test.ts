import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { ADMIN_PHONE, ADMIN_PASSWORD, roster } from '../src/seed.js';
import { periodParticipants } from '../src/participants.js';
import { applyWecomDirectory, directoryStatus, syncWecomDirectory } from '../src/wecomDirectory.js';
import { WecomClient } from '../src/wecom.js';
import type { WecomDirectory } from '../src/wecom.js';
import { config, FakeWecom } from './helpers/fakeWecom.js';

const source = (): WecomDirectory => ({
  departments: [{ id: 1, name: '集团', parentid: 0 }, { id: 10, name: '天瑞公司', parentid: 1 },
    { id: 11, name: '技术中心', parentid: 10 }, { id: 12, name: '其他部门', parentid: 10 }],
  members: [{ userid: 'cadre.one', name: '梁三龙', department: [11], main_department: 11, position: '总监', status: 1 },
    { userid: 'staff.one', name: '企业普通员工', department: [12], position: '工程师', status: 1 },
    { userid: 'staff.disabled', name: '停用成员', department: [12], status: 2 }],
});

describe('企业微信完整通讯录与干部关联', () => {
  let db: DatabaseSync; let service: FakeWecom; let app: ReturnType<typeof createApp>; let admin: ReturnType<typeof request.agent>;
  beforeEach(async () => {
    db = openDatabase(':memory:'); service = new FakeWecom(); service.directoryData = source();
    app = createApp({ db, wecom: service, serveStatic: false, secureCookies: false }); admin = request.agent(app);
    await admin.post('/api/auth/login/password').send({ phone: ADMIN_PHONE, password: ADMIN_PASSWORD }).expect(200);
  });
  afterEach(() => db.close());
  async function sync() { return admin.post('/api/admin/wecom-directory/sync').expect(200); }
  async function loginMember(id: string) {
    service.memberId = id; service.mobileUsers.clear();
    const agent = request.agent(app);
    const start = await agent.get('/api/auth/wecom/start').set('Host', 'app.test:4029').query({ mode: 'oauth' }).expect(302);
    const state = new URL(start.headers.location).searchParams.get('state');
    await agent.get('/api/auth/wecom/callback').query({ state, code: 'verified-code' }).expect(302); return agent;
  }
  test('同步全部成员但不批量授予干部权限，错误旧手机号不妨碍唯一姓名与部门关联', async () => {
    const before = periodParticipants(db, 1);
    const result = await sync(); assert.equal(result.body.total, 3);
    const list = await admin.get('/api/admin/users').expect(200);
    const cadre = list.body.items.find((user: { id: number }) => user.id === 1);
    assert.equal(cadre.wecomUserId, 'cadre.one'); assert.equal(cadre.phone, ''); assert.equal(cadre.directoryManaged, true);
    assert.equal(db.prepare('SELECT phone FROM users WHERE id=1').get()!.phone, roster[0][2]);
    const member = list.body.items.find((user: { wecomUserId: string }) => user.wecomUserId === 'staff.one');
    assert.ok(member.id < 0); assert.equal(member.role, 'visitor');
    assert.equal(db.prepare('SELECT count(*) AS n FROM users').get()!.n, 34);
    assert.deepEqual(periodParticipants(db, 1), before);
    const ordinary = await loginMember('staff.one');
    assert.equal((await ordinary.get('/api/me').expect(200)).body.user.role, 'visitor');
    await ordinary.get('/api/periods').expect(403); await ordinary.get('/api/admin/users').expect(403);
    const existing = await loginMember('cadre.one'); assert.equal((await existing.get('/api/me').expect(200)).body.user.id, 1);
  });
  test('组中可以选择普通企业成员，保存后生成稳定干部账号、立即开放本人会话且不生成默认密码', async () => {
    await sync(); const visitor = await loginMember('staff.one');
    const list = await admin.get('/api/admin/users').expect(200);
    const item = list.body.items.find((user: { wecomUserId: string }) => user.wecomUserId === 'staff.one');
    const group = await admin.post('/api/admin/personnel-groups').send({ name: '新增企业干部', memberIds: [1, item.id, item.id] }).expect(201);
    assert.equal(group.body.group.memberCount, 2); assert.ok(group.body.group.memberIds.every((id: number) => id > 0));
    const id = group.body.group.memberIds.find((value: number) => value !== 1);
    const me = (await visitor.get('/api/me').expect(200)).body.user;
    assert.equal(me.id, id); assert.equal(me.phone, '');
    assert.equal(db.prepare('SELECT password_hash FROM users WHERE id=?').get(id)!.password_hash, '!wecom-only');
    await visitor.get('/api/evaluation-tasks?periodId=1').expect(403);
    const cycle = await admin.post('/api/admin/periods').send({ year: 2042, quarter: 1, name: '企业成员周期', startAt: '2042-01-01T00:00:00Z', endAt: '2042-03-31T23:59:59Z', participantIds: [1, id] }).expect(201);
    assert.ok(periodParticipants(db, cycle.body.period.id).every((person) => person.phone === ''));
    await sync(); assert.equal(db.prepare('SELECT count(*) AS n FROM users').get()!.n, 35);
    const second = await admin.post('/api/admin/personnel-groups').send({ name: '交叉组', memberIds: [item.id] }).expect(201);
    assert.deepEqual(second.body.group.memberIds, [id]);
  });
  test('非法、停用成员不允许入组，失败时回滚已建立的干部账号', async () => {
    await sync(); const list = await admin.get('/api/admin/users').expect(200);
    const staff = list.body.items.find((user: { wecomUserId: string }) => user.wecomUserId === 'staff.one');
    const disabled = list.body.items.find((user: { wecomUserId: string }) => user.wecomUserId === 'staff.disabled');
    for (const memberIds of [[disabled.id], [staff.id, -999999], [0], [1.5]]) await admin.post('/api/admin/personnel-groups').send({ name: '不应保存', memberIds }).expect(400);
    assert.equal(db.prepare('SELECT count(*) AS n FROM users').get()!.n, 34);
    assert.equal(db.prepare("SELECT count(*) AS n FROM personnel_groups WHERE name='不应保存'").get()!.n, 0);
    const ordinary = await loginMember('staff.one');
    await ordinary.post('/api/admin/wecom-directory/sync').expect(403);
    await ordinary.post('/api/admin/personnel-groups').send({ name: '越权', memberIds: [staff.id] }).expect(403);
  });
  test('重复同步使用成员账号更新姓名、部门及可见手机号，保留旧周期和组名单', async () => {
    await sync(); const rosterBefore = periodParticipants(db, 1);
    const membershipsBefore = db.prepare('SELECT * FROM personnel_group_members ORDER BY group_id,user_id').all();
    service.directoryData.members[0] = { ...service.directoryData.members[0], name: '企业微信新姓名', department: [12], main_department: 12, position: '企业新岗位', mobile: '13900000123' };
    await sync(); const row = db.prepare('SELECT * FROM users WHERE id=1').get()!;
    assert.equal(row.name, '企业微信新姓名'); assert.equal(row.phone, '13900000123'); assert.equal(row.position, '企业新岗位');
    assert.equal(db.prepare('SELECT full_path FROM departments WHERE id=?').get(Number(row.department_id))!.full_path, '天瑞公司/其他部门');
    assert.deepEqual(periodParticipants(db, 1), rosterBefore); assert.deepEqual(db.prepare('SELECT * FROM personnel_group_members ORDER BY group_id,user_id').all(), membershipsBefore);
    assert.equal(db.prepare('SELECT count(*) AS n FROM wecom_notifications').get()!.n, 0);
    await admin.put('/api/admin/users/1').send({ name: '本地覆盖' }).expect(400);
    await admin.put('/api/admin/users/1').send({ isActive: false }).expect(200);
    await sync(); assert.equal(db.prepare('SELECT is_active FROM users WHERE id=1').get()!.is_active, 0);
  });
  test('重名、组织不符和多个本地候选都不会自动关联，管理员权限不会按姓名匹配', async () => {
    service.directoryData.members.push({ userid: 'same.name', name: '梁三龙', department: [11], status: 1 });
    service.directoryData.members.push({ userid: 'admin.name', name: '系统管理员', department: [11], status: 1 });
    await sync(); assert.equal(db.prepare('SELECT count(*) AS n FROM wecom_bindings').get()!.n, 0);
    service.directoryData.members = source().members;
    db.prepare("UPDATE users SET name='梁三龙',department_id=1 WHERE id=2").run();
    await sync(); assert.equal(db.prepare('SELECT count(*) AS n FROM wecom_bindings').get()!.n, 0);
    db.prepare("UPDATE users SET name='其他人' WHERE id=2").run(); service.directoryData.members[0].department = [12]; service.directoryData.members[0].main_department = 12;
    await sync(); assert.equal(db.prepare('SELECT count(*) AS n FROM wecom_bindings').get()!.n, 0);
  });
  test('企业微信同步人员可在人员管理直接切换管理员与评价人身份', async () => {
    await sync(); await loginMember('cadre.one');
    await admin.put('/api/admin/users/1').send({ role: 'admin' }).expect(200);
    assert.equal(db.prepare('SELECT role FROM users WHERE id=1').get()!.role, 'admin');
    assert.equal(db.prepare('SELECT count(*) AS n FROM sessions WHERE user_id=1').get()!.n, 0);
    await sync(); assert.equal(db.prepare('SELECT role FROM users WHERE id=1').get()!.role, 'admin');
    const promoted = await loginMember('cadre.one');
    assert.equal((await promoted.get('/api/me').expect(200)).body.user.role, 'admin');
    await promoted.get('/api/admin/users').expect(200);
    await promoted.get('/api/evaluation-tasks?periodId=1').expect(403);
    await admin.put('/api/admin/users/1').send({ role: 'evaluator' }).expect(200);
    await promoted.get('/api/me').expect(401);
    const restored = await loginMember('cadre.one');
    assert.equal((await restored.get('/api/me').expect(200)).body.user.role, 'evaluator');
    await restored.get('/api/evaluation-tasks?periodId=1').expect(200);
    await admin.put('/api/admin/users/1').send({ name: '本地覆盖' }).expect(400);
  });
  test('不完整或失败同步保留上次完整结果，下次可继续同步', async () => {
    await sync(); const before = JSON.stringify(db.prepare('SELECT * FROM wecom_directory ORDER BY id').all()); const status = directoryStatus(db, config.corpId);
    assert.throws(() => applyWecomDirectory(db, config.corpId, { departments: [], members: [] }));
    const original = service.directory.bind(service); service.directory = async () => { throw new Error('upstream failed'); };
    await assert.rejects(syncWecomDirectory(db, service));
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM wecom_directory ORDER BY id').all()), before); assert.deepEqual(directoryStatus(db, config.corpId), status);
    service.directory = original; await sync(); assert.equal(directoryStatus(db, config.corpId).total, 3);
  });
  test('离职或移出可见范围时关闭干部权限，历史名单和关联仍保留', async () => {
    await sync(); const member = await loginMember('cadre.one'); const before = periodParticipants(db, 1);
    service.directoryData.members = service.directoryData.members.filter((person) => person.userid !== 'cadre.one');
    await sync(); assert.equal((await member.get('/api/me').expect(200)).body.user.role, 'visitor');
    await member.get('/api/periods').expect(403); assert.deepEqual(periodParticipants(db, 1), before);
    assert.equal(db.prepare('SELECT wecom_user_id FROM wecom_bindings WHERE user_id=1').get()!.wecom_user_id, 'cadre.one');
  });
});

test('官方通讯录接口逐部门获取、并发去重，多部门成员保留主部门；缺失列表报错', async () => {
  let incomplete = false; const called: string[] = [];
  const client = new WecomClient(config, (async (input: string | URL | Request) => {
    const url = new URL(String(input)); called.push(url.pathname + ':' + (url.searchParams.get('department_id') ?? ''));
    let body: object;
    if (url.pathname.endsWith('/gettoken')) body = { errcode: 0, access_token: 'fake-token', expires_in: 7200 };
    else if (url.pathname.endsWith('/department/list')) body = { errcode: 0, department: source().departments };
    else if (incomplete && url.searchParams.get('department_id') === '12') body = { errcode: 0 };
    else body = { errcode: 0, userlist: [source().members[0]] };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch);
  const result = await client.directory(); assert.equal(result.members.length, 1); assert.equal(result.members[0].main_department, 11);
  assert.deepEqual(new Set(result.members[0].department), new Set([1, 10, 11, 12]));
  assert.equal(called.filter((path) => path.includes('/user/list')).length, 4);
  incomplete = true; await assert.rejects(client.directory(), /不完整/);
});
