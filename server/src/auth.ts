import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { toUser } from './domain.js';
import { fail, now } from './http.js';
import { hashToken } from './security.js';

export const SESSION_COOKIE = 'cadre_session';

export function sessionMiddleware(db: DatabaseSync) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    if (!token || !req.sessionId && token.length > 200) return next();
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
        req.user = toUser(row);
        req.sessionId = sessionId;
      }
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
