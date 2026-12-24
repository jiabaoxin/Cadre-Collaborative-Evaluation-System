import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { userById } from './domain.js';
import { fail, now } from './http.js';
import { hashToken, randomToken } from './security.js';
import { userForWecomMember } from './wecomAccounts.js';

export const SESSION_COOKIE = 'cadre_session';

export function startWecomSession(db: DatabaseSync, req: Request, res: Response, memberId: number): void {
  const token = randomToken();
  const createdAt = now();
  const maxAge = (Number(req.app.get('sessionDays')) || 7) * 86_400_000;
  const id = hashToken(token);
  db.prepare('INSERT INTO wecom_member_sessions(id,member_id,expires_at,created_at) VALUES(?,?,?,?)')
    .run(id, memberId, new Date(Date.now() + maxAge).toISOString(), createdAt);
  db.prepare('DELETE FROM wecom_member_sessions WHERE expires_at <= ?').run(createdAt);
  res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: Boolean(req.app.get('secureCookies')), path: '/', maxAge });
  req.user = userForWecomMember(db, memberId) ?? undefined;
  req.sessionId = id;
}

export function startSession(db: DatabaseSync, req: Request, res: Response, userId: number): void {
  const token = randomToken();
  const sessionId = hashToken(token);
  const createdAt = now();
  const sessionDays = Number(req.app.get('sessionDays')) || 7;
  const expiresAt = new Date(Date.now() + sessionDays * 86_400_000).toISOString();
  db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)')
    .run(sessionId, userId, expiresAt, createdAt, createdAt);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: Boolean(req.app.get('secureCookies')), path: '/', maxAge: sessionDays * 86_400_000,
  });
  req.sessionId = sessionId;
  req.user = userById(db, userId) ?? undefined;
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(createdAt);
}

export function revokeUserSessions(db: DatabaseSync, userId: number): void {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  db.prepare(`DELETE FROM wecom_member_sessions WHERE member_id IN (
    SELECT m.id FROM wecom_members m JOIN wecom_bindings b ON b.corp_id = m.corp_id AND b.wecom_user_id = m.wecom_user_id COLLATE NOCASE
    WHERE b.user_id = ?)`).run(userId);
}

export function sessionMiddleware(db: DatabaseSync) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    if (typeof token !== 'string' || !token || token.length > 200) return next();
    const sessionId = req.sessionId ?? hashToken(token);
    const row = db.prepare(`SELECT s.id AS session_id, s.expires_at, u.*, d.name AS department_name,
        d.full_path AS department_path, d.company
      FROM sessions s JOIN users u ON u.id = s.user_id
      LEFT JOIN departments d ON d.id = u.department_id
      WHERE s.id = ? AND u.is_active = 1`).get(sessionId) as Record<string, unknown> | undefined;
    if (row) {
      if (String(row.expires_at) <= now()) {
        db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
      } else {
        req.user = userById(db, Number(row.id)) ?? undefined;
        req.sessionId = sessionId;
      }
    } else {
      const session = db.prepare('SELECT member_id,expires_at FROM wecom_member_sessions WHERE id = ?').get(sessionId) as { member_id: number; expires_at: string } | undefined;
      if (session && session.expires_at > now()) {
        req.user = userForWecomMember(db, Number(session.member_id)) ?? undefined;
        if (req.user) req.sessionId = sessionId;
      } else if (session) db.prepare('DELETE FROM wecom_member_sessions WHERE id = ?').run(sessionId);
    }
    next();
  };
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) return next(fail(401, '请先登录'));
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) return next(fail(401, '请先登录'));
  if (req.user.role !== 'admin') return next(fail(403, '无权访问管理功能'));
  next();
}

export function requireEvaluator(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) return next(fail(401, '请先登录'));
  if (req.user.role !== 'evaluator') return next(fail(403, '该功能仅限评价人使用'));
  next();
}
