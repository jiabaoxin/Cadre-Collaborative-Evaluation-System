import type { NextFunction, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';

export class HttpError extends Error {
  constructor(public status: number, message: string, public fields?: Record<string, string>) {
    super(message);
  }
}

export function fail(status: number, message: string, fields?: Record<string, string>): never {
  throw new HttpError(status, message, fields);
}

export function asyncRoute(handler: (req: Request, res: Response, next: NextFunction) => unknown) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export function requiredId(value: string | undefined, label = 'ID'): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) fail(400, `${label}格式不正确`);
  return id;
}

export function bodyObject(req: Request): Record<string, unknown> {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) fail(400, '请求内容格式不正确');
  return req.body as Record<string, unknown>;
}

export function text(value: unknown, label: string, options: { required?: boolean; max?: number } = {}): string {
  if (value == null) value = '';
  if (typeof value !== 'string') fail(400, `${label}格式不正确`);
  const result = (value as string).trim();
  if (options.required && !result) fail(400, `请填写${label}`, { [label]: `请填写${label}` });
  if (options.max && result.length > options.max) fail(400, `${label}不能超过${options.max}个字符`);
  return result;
}

export function phone(value: unknown): string {
  const result = text(value, '手机号', { required: true });
  if (!/^1\d{10}$/.test(result)) fail(400, '请输入正确的11位手机号', { phone: '请输入正确的11位手机号' });
  return result;
}

export function now(): string {
  return new Date().toISOString();
}

export function audit(db: DatabaseSync, req: Request, action: string, entityType = '', entityId: string | number = '', metadata: unknown = {}): void {
  db.prepare(`INSERT INTO audit_logs
    (actor_user_id, action, entity_type, entity_id, metadata_json, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(req.user?.role === 'visitor' ? null : req.user?.id ?? null, action, entityType, String(entityId), JSON.stringify(metadata), req.ip ?? '', now());
}

export function pageParams(query: Request['query'], defaults = { pageSize: 20, allowed: [15, 20] }) {
  const page = Math.max(1, Number.parseInt(String(query.page ?? '1'), 10) || 1);
  const pageSize = Number.parseInt(String(query.pageSize ?? defaults.pageSize), 10);
  if (!defaults.allowed.includes(pageSize)) fail(400, `每页数量仅支持${defaults.allowed.join('或')}条`);
  return { page, pageSize, offset: (page - 1) * pageSize };
}
