import { Router } from 'express';
import type { Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { startWecomSession } from '../auth.js';
import { identifyWecomMember } from '../wecomAccounts.js';
import { asyncRoute, audit, fail, HttpError, now } from '../http.js';
import { hashToken, randomToken } from '../security.js';
import type { WecomService } from '../wecom.js';
import { WECOM_BIND_COOKIE, WECOM_STATE_COOKIE } from '../wecomBinding.js';
import type { WecomTicket } from '../wecomBinding.js';

export function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string' || value.length > 1000 || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u001f]/.test(value)) return '/';
  const url = new URL(value, 'https://cadre.invalid');
  if (url.origin !== 'https://cadre.invalid' || /^\/(?:api|login)(?:\/|$)/.test(url.pathname)) return '/';
  return url.pathname + url.search + url.hash;
}

export function createWecomRouter(db: DatabaseSync, wecom?: WecomService) {
  const router = Router();
  router.use('/auth/wecom', (_req, res, next) => { res.set('Cache-Control', 'no-store'); res.set('Referrer-Policy', 'no-referrer'); next(); });
  const cookieOptions = (req: Request) => ({ httpOnly: true, sameSite: 'lax' as const, secure: Boolean(req.app.get('secureCookies')), path: '/api/auth', maxAge: 10 * 60_000 });
  function ticket(req: Request, res: Response, cookie: string, returnTo: string, userId: string | null): string {
    const token = randomToken();
    db.prepare('DELETE FROM wecom_login_tickets WHERE expires_at <= ?').run(now());
    db.prepare('INSERT INTO wecom_login_tickets (id, corp_id, wecom_user_id, return_to, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(hashToken(token), wecom!.config.corpId, userId, returnTo, new Date(Date.now() + 10 * 60_000).toISOString());
    res.cookie(cookie, token, cookieOptions(req));
    return token;
  }
  router.get('/auth/wecom/config', (req, res) => {
    res.json({ enabled: Boolean(wecom), inWecom: /wxwork/i.test(req.get('user-agent') ?? ''), binding: false });
  });
  router.post('/auth/wecom/cancel-binding', (req, res) => {
    const oldToken: unknown = req.cookies?.[WECOM_BIND_COOKIE];
    if (typeof oldToken === 'string' && oldToken.length <= 200) db.prepare('DELETE FROM wecom_login_tickets WHERE id=? AND wecom_user_id IS NOT NULL').run(hashToken(oldToken));
    res.clearCookie(WECOM_BIND_COOKIE, { ...cookieOptions(req), maxAge: undefined });
    res.status(204).end();
  });
  router.get('/auth/wecom/start', (req, res) => {
    if (!wecom) fail(503, '企业微信登录尚未启用');
    const returnTo = safeReturnTo(req.query.returnTo);
    const canonical = new URL(wecom.config.baseUrl);
    if (req.get('host')?.toLowerCase() !== canonical.host) {
      const startUrl = new URL('/api/auth/wecom/start', canonical);
      startUrl.searchParams.set('returnTo', returnTo);
      if (req.query.mode === 'qr' || req.query.mode === 'oauth') startUrl.searchParams.set('mode', req.query.mode);
      res.redirect(startUrl.toString());
      return;
    }
    const state = ticket(req, res, WECOM_STATE_COOKIE, returnTo, null);
    const qr = req.query.mode === 'qr' || (req.query.mode !== 'oauth' && !/wxwork/i.test(req.get('user-agent') ?? ''));
    res.redirect(wecom.authorizationUrl(state, qr));
  });
  router.get('/auth/wecom/callback', asyncRoute(async (req, res) => {
    res.clearCookie(WECOM_STATE_COOKIE, { ...cookieOptions(req), maxAge: undefined });
    try {
      if (!wecom) fail(503, '企业微信登录尚未启用');
      const state = req.query.state;
      if (typeof state !== 'string' || state.length > 200 || !state || req.cookies?.[WECOM_STATE_COOKIE] !== state) fail(400, '企业微信登录校验失败，请在同一浏览器重新登录');
      const stored = db.prepare('SELECT * FROM wecom_login_tickets WHERE id = ? AND corp_id = ? AND wecom_user_id IS NULL AND expires_at > ?')
        .get(hashToken(state), wecom.config.corpId, now()) as WecomTicket | undefined;
      if (!stored || !db.prepare('DELETE FROM wecom_login_tickets WHERE id = ?').run(stored.id).changes) fail(400, '企业微信登录已过期或已使用，请重新登录');
      const code = req.query.code;
      if (typeof code !== 'string' || !code || code.length > 512) fail(400, '企业微信授权未完成，请重新登录');
      const wecomUserId = await wecom.identity(code);
      const memberId = await identifyWecomMember(db, wecom, wecomUserId);
      startWecomSession(db, req, res, memberId);
      res.clearCookie(WECOM_BIND_COOKIE, { ...cookieOptions(req), maxAge: undefined });
      audit(db, req, '企业微信登录成功', 'wecom_member', memberId, { evaluationAccess: req.user?.role !== 'visitor' });
      const target = safeReturnTo(stored.return_to);
      res.redirect(req.user?.role === 'admin' ? (target.startsWith('/admin') ? target : '/admin') : req.user?.role === 'visitor' ? '/' : (target.startsWith('/admin') ? '/' : target));
    } catch (error) {
      const message = error instanceof HttpError ? error.message : '企业微信登录暂时失败，请稍后重试';
      if (!(error instanceof HttpError)) console.error('企业微信登录处理异常');
      res.redirect(`/login?wecomError=${encodeURIComponent(message)}`);
    }
  }));
  return router;
}
