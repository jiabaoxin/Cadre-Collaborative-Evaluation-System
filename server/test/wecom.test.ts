import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/db.js';
import { HttpError } from '../src/http.js';
import { ADMIN_PASSWORD, ADMIN_PHONE, roster } from '../src/seed.js';
import { safeReturnTo } from '../src/routes/wecom.js';
import { bindWecomUser } from '../src/wecomBinding.js';
import { WecomClient } from '../src/wecom.js';
import { config, FakeWecom } from './helpers/fakeWecom.js';

describe('企业微信直接登录与干部名单权限', () => {
  let db: DatabaseSync;
  let app: Express;
  let service: FakeWecom;
  before(() => { db = openDatabase(':memory:'); });
  beforeEach(() => {
    db.exec('DELETE FROM wecom_bindings; DELETE FROM wecom_login_tickets; DELETE FROM sessions; DELETE FROM wecom_member_sessions; DELETE FROM wecom_members; DELETE FROM wecom_unmatched_mobiles; DELETE FROM reminders; UPDATE users SET is_active=1;');
    service = new FakeWecom();
    app = createApp({ db, wecom: service, serveStatic: false, secureCookies: false });
  });
  after(() => db.close());
  async function start(agent: ReturnType<typeof request.agent>, target='/?periodId=1') {
    const response=await agent.get('/api/auth/wecom/start').set('Host','app.test:4029').query({mode:'oauth',returnTo:target}).expect(302);
    const url=new URL(response.headers.location);
    assert.equal(url.hostname,'open.weixin.qq.com');
    assert.equal(url.searchParams.get('redirect_uri'),config.baseUrl+'/api/auth/wecom/callback');
    assert.equal(url.searchParams.has('secret'),false);
    assert.match(response.headers['set-cookie'][0],/HttpOnly/);
    assert.equal(response.headers['cache-control'],'no-store');
    return url.searchParams.get('state')!;
  }
  async function login(agent: ReturnType<typeof request.agent>) {
    const state=await start(agent);
    return agent.get('/api/auth/wecom/callback').query({state,code:'single-use-code'}).expect(302);
  }
  async function administrator(target=app) {
    const agent=request.agent(target);
    await agent.post('/api/auth/login/password').send({phone:ADMIN_PHONE,password:ADMIN_PASSWORD}).expect(200);
    return agent;
  }
  test('关闭接入时普通登录可用，公开配置不暴露应用凭证',async()=>{
    const disabled=createApp({db,wecom:false,serveStatic:false,secureCookies:false});
    assert.deepEqual((await request(disabled).get('/api/auth/wecom/config').expect(200)).body,{enabled:false,inWecom:false,binding:false});
    await request(disabled).get('/api/auth/wecom/start').expect(503);
    await administrator(disabled);
    const result=await request(app).get('/api/auth/wecom/config').set('User-Agent','MicroMessenger wxwork').expect(200);
    assert.deepEqual(result.body,{enabled:true,inWecom:true,binding:false});
    assert.equal(JSON.stringify(result.body).includes(config.secret),false);
  });
  test('已匹配干部直接登录，保留周期参数、一次性校验及 HttpOnly 会话',async()=>{
    bindWecomUser(db,1,config.corpId,service.memberId);
    const agent=request.agent(app);const state=await start(agent);
    const response=await agent.get('/api/auth/wecom/callback').query({state,code:'code'}).expect(302);
    assert.equal(response.headers.location,'/?periodId=1');
    assert.match(response.headers['set-cookie'].join(';'),/cadre_session=.*HttpOnly/);
    assert.equal((await agent.get('/api/me').expect(200)).body.user.id,1);
    await request(app).get('/api/auth/wecom/callback').set('Cookie',`cadre_wecom_state=${state}`).query({state,code:'code'}).expect(302);
    assert.equal(service.identityCalls,1);
    await agent.post('/api/auth/logout').expect(200);await agent.get('/api/me').expect(401);
  });
  test('state 必须匹配同一浏览器，过期与重放不会调用身份接口',async()=>{
    const agent=request.agent(app);const state=await start(agent);
    await request(app).get('/api/auth/wecom/callback').query({state,code:'code'}).expect(302);
    db.prepare('UPDATE wecom_login_tickets SET expires_at=?').run('2000-01-01T00:00:00.000Z');
    await agent.get('/api/auth/wecom/callback').query({state,code:'code'}).expect(302);
    assert.equal(service.identityCalls,0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM wecom_member_sessions').get()!.n,0);
  });
  test('首次按企业微信核实的手机号匹配干部，无需密码绑定',async()=>{
    service.profile.mobile=roster[0][2];
    const agent=request.agent(app);const response=await login(agent);
    assert.equal(response.headers.location,'/?periodId=1');
    const me=await agent.get('/api/me').expect(200);
    assert.equal(me.body.user.id,1);assert.equal(me.body.user.role,'evaluator');
    assert.equal(db.prepare('SELECT wecom_user_id FROM wecom_bindings WHERE user_id=1').get()!.wecom_user_id,service.memberId);
    assert.equal((await agent.get('/api/auth/wecom/config').expect(200)).body.binding,false);
  });
  test('手机号字段受限时使用官方手机号查询账号，不按姓名授予权限',async()=>{
    const agent=request.agent(app);await login(agent);
    assert.equal((await agent.get('/api/me').expect(200)).body.user.id,1);
    assert.ok(service.lookups.includes(roster[0][2]));
    service.memberId='different.person';service.profile.name=String(db.prepare('SELECT name FROM users WHERE id=1').get()!.name);
    const outsider=request.agent(app);await login(outsider);
    assert.equal((await outsider.get('/api/me').expect(200)).body.user.role,'visitor');
  });
  test('所有企业成员可直接登录，名单外不能读取周期、评价、结果或管理接口',async()=>{
    service.memberId='outside.member';service.mobileUsers.clear();
    const agent=request.agent(app);const response=await login(agent);
    assert.equal(response.headers.location,'/');
    const me=await agent.get('/api/me').expect(200);
    assert.equal(me.body.user.role,'visitor');assert.ok(me.body.user.id<0);
    for(const path of ['/api/periods','/api/periods/current','/api/evaluation-tasks','/api/evaluations/worksheet?periodId=1','/api/evaluations/1','/api/my/person-result?periodId=1','/api/admin/users','/api/admin/personnel-groups']) await agent.get(path).expect(403);
    await agent.put('/api/evaluations/draft').send({periodId:1,targetUserId:1,scores:[]}).expect(403);
    await agent.post('/api/me/password').send({oldPassword:'unused',newPassword:'newPassword'}).expect(403);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM evaluations').get()!.n,0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get()!.n,34);
  });
  test('管理员将访客加入干部名单后可即时获取权限，停用后立即恢复为访客',async()=>{
    service.memberId='outside.member';service.mobileUsers.clear();
    const agent=request.agent(app);await login(agent);
    assert.equal((await agent.get('/api/me').expect(200)).body.user.role,'visitor');
    const admin=await administrator();
    await admin.put('/api/admin/users/1').send({wecomUserId:service.memberId}).expect(200);
    assert.equal((await agent.get('/api/me').expect(200)).body.user.id,1);
    await agent.get('/api/evaluation-tasks?periodId=1').expect(200);
    await admin.put('/api/admin/users/1').send({isActive:false}).expect(200);
    assert.equal((await agent.get('/api/me').expect(200)).body.user.role,'visitor');
    await agent.get('/api/evaluation-tasks?periodId=1').expect(403);
  });
  test('新增干部时自动核实手机号，已登录员工刷新即可识别，无需人工绑定',async()=>{
    service.memberId='new.cadre';service.mobileUsers.clear();
    const agent=request.agent(app);await login(agent);
    assert.equal((await agent.get('/api/me').expect(200)).body.user.role,'visitor');
    service.mobileUsers.set('13900000881',service.memberId);
    const admin=await administrator();
    const added=await admin.post('/api/admin/users').send({name:'新增干部',phone:'13900000881',departmentId:1}).expect(201);
    assert.equal(added.body.wecomMatch.status,'matched');
    const me=await agent.get('/api/me').expect(200);
    assert.equal(me.body.user.id,added.body.user.id);assert.equal(me.body.user.role,'evaluator');
    assert.deepEqual((await agent.get('/api/periods').expect(200)).body.items,[]);
    await request(app).get('/api/me').set('Cookie','cadre_session=j:%7B%7D').expect(401);
  });
  test('管理员保留原角色；扫码、手机授权使用相同回调并限制跳转目标',async()=>{
    const adminId=Number(db.prepare('SELECT id FROM users WHERE phone=?').get(ADMIN_PHONE)!.id);
    bindWecomUser(db,adminId,config.corpId,service.memberId);
    const agent=request.agent(app);assert.equal((await login(agent)).headers.location,'/admin');
    const response=await request(app).get('/api/auth/wecom/start?mode=qr').set('Host','app.test:4029').expect(302);
    const url=new URL(response.headers.location);assert.equal(url.origin+url.pathname,'https://open.work.weixin.qq.com/wwopen/sso/qrConnect');
    assert.equal(url.searchParams.get('agentid'),config.agentId);
    for(const value of ['https://evil.test','//evil.test','/\\evil.test','/api/auth/logout','/login','/a/../../api/me','/\r\nevil']) assert.equal(safeReturnTo(value),'/');
    const canonical=await request(app).get('/api/auth/wecom/start?mode=qr').expect(302);
    assert.equal(new URL(canonical.headers.location).origin,config.baseUrl);assert.equal(canonical.headers['set-cookie'],undefined);
  });
  test('干部账号匹配唯一，群发标识被拒绝且人员修改保持原子性',async()=>{
    const admin=await administrator();
    await admin.put('/api/admin/users/1').send({wecomUserId:'member.one'}).expect(200);
    const original=db.prepare('SELECT name FROM users WHERE id=2').get()!.name;
    await admin.put('/api/admin/users/2').send({name:'must-not-change',wecomUserId:'member.one'}).expect(409);
    assert.equal(db.prepare('SELECT name FROM users WHERE id=2').get()!.name,original);
    await admin.put('/api/admin/users/2').send({wecomUserId:'@all'}).expect(400);
    await admin.put('/api/admin/users/2').send({wecomUserId:'one|two'}).expect(400);
    await admin.put('/api/admin/users/1').send({wecomUserId:''}).expect(200);
  });
  test('催办可自动匹配收件人，失败不丢失站内提醒',async()=>{
    const admin=await administrator();const path='/api/admin/progress/users/1/remind?periodId=1';
    service.mobileUsers.clear();
    let response=await admin.post(path).expect(201);assert.equal(response.body.wecom.status,'unbound');assert.equal(service.sent.length,0);
    service.mobileUsers.set(roster[0][2],service.memberId);
    db.prepare('DELETE FROM wecom_unmatched_mobiles').run();
    response=await admin.post(path).expect(201);assert.equal(response.body.wecom.status,'sent');
    assert.deepEqual(service.sent,[{userId:service.memberId,periodId:1,remaining:32}]);
    service.error=new HttpError(502,'服务器 IP 尚未加入企业微信的企业可信 IP（60020）');
    response=await admin.post(path).expect(201);assert.equal(response.body.wecom.status,'failed');assert.match(response.body.wecom.message,/60020/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reminders WHERE user_id=1').get()!.n,3);
  });
});

describe('企业微信 API 客户端', () => {
  const json = (value: object) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
  test('并发身份请求共用缓存凭证，过期凭证只刷新重试一次', async () => {
    let tokens = 0; let identities = 0;
    const fetcher: typeof fetch = async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/gettoken')) { tokens++; return json({ access_token: 'token-' + tokens, expires_in: 7200 }); }
      identities++;
      return json({ errcode: 0, userid: 'member.one' });
    };
    const client = new WecomClient(config, fetcher);
    assert.deepEqual(await Promise.all([client.identity('one'), client.identity('two')]), ['member.one', 'member.one']);
    assert.equal(tokens, 1); assert.equal(identities, 2);
    let refreshes = 0; let calls = 0;
    const expired = new WecomClient(config, async (input) => {
      if (new URL(String(input)).pathname.endsWith('/gettoken')) { refreshes++; return json({ access_token: 'refreshed', expires_in: 7200 }); }
      calls++; return json(calls === 1 ? { errcode: 42001 } : { errcode: 0, UserId: 'member.two' });
    });
    assert.equal(await expired.identity('code'), 'member.two');
    assert.equal(refreshes, 2); assert.equal(calls, 2);
  });
  test('外部联系人和异常响应不能建立成员身份，网络错误不暴露 Secret', async () => {
    const outside = new WecomClient(config, async (input) => json(new URL(String(input)).pathname.endsWith('/gettoken') ? { access_token: 'token', expires_in: 7200 } : { errcode: 0, openid: 'external-visitor' }));
    await assert.rejects(outside.identity('code'), (error: unknown) => error instanceof HttpError && error.status === 403);
    const unavailable = new WecomClient(config, async () => { throw new Error('URL includes ' + config.secret); });
    await assert.rejects(unavailable.identity('code'), (error: unknown) => error instanceof HttpError && !error.message.includes(config.secret));
  });
  test('催办卡片只含必要进度和周期链接，拒绝群发且校验部分失败', async () => {
    let message: Record<string, any> = {}; let invalid = false;
    const client = new WecomClient(config, async (input, options) => {
      if (new URL(String(input)).pathname.endsWith('/gettoken')) return json({ access_token: 'token', expires_in: 7200 });
      message = JSON.parse(String(options!.body));
      return json(invalid ? { errcode: 0, invaliduser: 'member.one' } : { errcode: 0, msgid: 'message-one' });
    });
    const period = { id: 2, name: '<季度&评价>', endAt: '2027-01-10T23:59:59.999Z' };
    await assert.rejects(client.sendReminder('@all', period, 3));
    await assert.rejects(client.sendReminder('one|two', period, 3));
    await client.sendReminder('member.one', period, 3);
    assert.equal(message.touser, 'member.one'); assert.equal(message.agentid, 1000083);
    assert.equal(message.textcard.url, 'http://app.test:4029/?periodId=2');
    assert.match(message.textcard.description, /&lt;季度&amp;评价&gt;/);
    assert.equal(message.enable_duplicate_check, 1);
    assert.equal(JSON.stringify(message).includes(config.secret), false);
    invalid = true;
    await assert.rejects(client.sendReminder('member.one', period, 3), /未送达/);
  });
});
