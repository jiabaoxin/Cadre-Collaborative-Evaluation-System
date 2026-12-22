import { Router } from 'express';
import type { Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { requireAuth, SESSION_COOKIE } from '../auth.js';
import { userById } from '../domain.js';
import { audit, bodyObject, fail, now, phone, text } from '../http.js';
import { hashPassword, hashToken, randomToken, verificationCode, verifyPassword } from '../security.js';

interface AppLike { get(name: string): unknown }
interface Bucket { start: number; count: number }
const buckets = new Map<string, Bucket>();
function limited(key: string, limit: number, windowMs: number): boolean {
  const time = Date.now();
  const old = buckets.get(key);
  if (!old || time - old.start >= windowMs) {
    buckets.set(key, { start: time, count: 1 });
    return false;
  }
  old.count += 1;
  return old.count > limit;
}

export function createAuthRouter(db: DatabaseSync, app: AppLike) {
  const router = Router();
  const sessionDays = Number(app.get('sessionDays')) || 7;
  const secureCookies = Boolean(app.get('secureCookies'));
  const demoSms = Boolean(app.get('demoSms'));

  function startSession(req: Request, res: Response, userId: number): void {
    const token = randomToken();
    const sessionId = hashToken(token);
    const createdAt = now();
    const expiresAt = new Date(Date.now() + sessionDays * 86_400_000).toISOString();
    db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)')
      .run(sessionId, userId, expiresAt, createdAt, createdAt);
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true, sameSite: 'lax', secure: secureCookies, path: '/', maxAge: sessionDays * 86_400_000,
    });
    req.sessionId = sessionId;
    req.user = userById(db, userId) ?? undefined;
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(createdAt);
  }

  router.post('/auth/login/password', (req, res) => {
    const body = bodyObject(req);
    const login = phone(body.phone);
    const password = text(body.password, '密码', { required: true, max: 200 });
    const ip = req.ip ?? '';
    const passwordKey = `password:${login}:${ip}`;
    if (limited(passwordKey, 10, 15 * 60_000) || limited(`password-ip:${ip}`, 80, 15 * 60_000)) {
      fail(429, '登录尝试过于频繁，请稍后再试');
    }
    const row = db.prepare('SELECT id, password_hash, is_active FROM users WHERE phone = ?').get(login) as
      { id: number; password_hash: string; is_active: number } | undefined;
    if (!row || !row.is_active || !verifyPassword(password, row.password_hash)) {
      audit(db, req, '登录失败', 'auth', login, { method: 'password' });
      fail(401, '手机号或密码不正确');
    }
    buckets.delete(passwordKey);
    startSession(req, res, row.id);
    audit(db, req, '密码登录成功', 'user', row.id);
    res.json({ user: req.user });
  });

  router.post('/auth/code/send', (req, res) => {
    const body = bodyObject(req);
    const login = phone(body.phone);
    const ip = req.ip ?? '';
    if (limited(`phone:${login}`, 10, 60 * 60_000) || limited(`ip:${ip}`, 40, 15 * 60_000)) {
      fail(429, '验证码请求过于频繁，请稍后再试');
    }
    const latest = db.prepare('SELECT created_at FROM verification_codes WHERE phone = ? ORDER BY id DESC LIMIT 1').get(login) as
      { created_at: string } | undefined;
    const retryAfter = latest ? Math.ceil((new Date(latest.created_at).getTime() + 60_000 - Date.now()) / 1000) : 0;
    if (retryAfter > 0) fail(429, `请在${retryAfter}秒后重新发送`);
    const code = verificationCode();
    const createdAt = now();
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    db.prepare(`INSERT INTO verification_codes (phone, code_hash, expires_at, request_ip, created_at)
      VALUES (?, ?, ?, ?, ?)`).run(login, hashToken(`${login}:${code}`), expiresAt, ip, createdAt);
    res.json({ message: '验证码已发送', expiresIn: 300, resendAfter: 60, retryAfter: 60, ...(demoSms ? { demoCode: code } : {}) });
  });

  router.post('/auth/login/code', (req, res) => {
    const body = bodyObject(req);
    const login = phone(body.phone);
    const code = text(body.code, '验证码', { required: true });
    if (!/^\d{6}$/.test(code)) fail(400, '请输入6位数字验证码', { code: '请输入6位数字验证码' });
    const row = db.prepare(`SELECT * FROM verification_codes WHERE phone = ? AND consumed_at IS NULL
      ORDER BY id DESC LIMIT 1`).get(login) as Record<string, unknown> | undefined;
    if (!row || String(row.expires_at) <= now() || Number(row.attempts) >= 5) fail(401, '验证码不正确或已失效');
    if (hashToken(`${login}:${code}`) !== String(row.code_hash)) {
      const attempts = Number(row.attempts) + 1;
      db.prepare('UPDATE verification_codes SET attempts = ?, consumed_at = CASE WHEN ? >= 5 THEN ? ELSE consumed_at END WHERE id = ?')
        .run(attempts, attempts, now(), Number(row.id));
      audit(db, req, '登录失败', 'auth', login, { method: 'code' });
      fail(401, attempts >= 5 ? '验证码错误次数过多，请重新获取' : '验证码不正确或已失效');
    }
    const user = db.prepare('SELECT id, is_active FROM users WHERE phone = ?').get(login) as { id: number; is_active: number } | undefined;
    db.prepare('UPDATE verification_codes SET consumed_at = ? WHERE id = ?').run(now(), Number(row.id));
    if (!user || !user.is_active) fail(401, '验证码不正确或已失效');
    startSession(req, res, user.id);
    audit(db, req, '验证码登录成功', 'user', user.id);
    res.json({ user: req.user });
  });

  router.post('/auth/logout', (req, res) => {
    if (req.sessionId) db.prepare('DELETE FROM sessions WHERE id = ?').run(req.sessionId);
    res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'lax', secure: secureCookies, path: '/' });
    res.json({ message: '已退出登录' });
  });

  router.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));

  router.post('/me/password', requireAuth, (req, res) => {
    const body = bodyObject(req);
    const oldPassword = text(body.oldPassword ?? body.currentPassword, '原密码', { required: true });
    const newPassword = text(body.newPassword, '新密码', { required: true });
    if (newPassword.length < 8 || newPassword.length > 100) fail(400, '新密码长度应为8至100个字符', { newPassword: '新密码长度应为8至100个字符' });
    if (oldPassword === newPassword) fail(400, '新密码不能与原密码相同');
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user!.id) as { password_hash: string };
    if (!verifyPassword(oldPassword, row.password_hash)) fail(400, '原密码不正确', { oldPassword: '原密码不正确' });
    db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(hashPassword(newPassword), now(), req.user!.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(req.user!.id, req.sessionId!);
    audit(db, req, '修改密码', 'user', req.user!.id);
    res.json({ message: '密码修改成功' });
  });

  return router;
}
