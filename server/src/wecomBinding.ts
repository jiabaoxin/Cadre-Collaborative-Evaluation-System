import type { Request } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { fail, now } from './http.js';
import type { WecomService } from './wecom.js';
import { isWecomUserId } from './wecom.js';

export const WECOM_STATE_COOKIE = 'cadre_wecom_state';
export const WECOM_BIND_COOKIE = 'cadre_wecom_binding';
export interface WecomTicket { id: string; corp_id: string; wecom_user_id: string | null; return_to: string; expires_at: string }

export function bindWecomUser(db: DatabaseSync, userId: number, corpId: string, wecomUserId: string): void {
  const existing = db.prepare('SELECT user_id FROM wecom_bindings WHERE corp_id = ? AND wecom_user_id = ? COLLATE NOCASE').get(corpId, wecomUserId) as { user_id: number } | undefined;
  if (existing && Number(existing.user_id) !== userId) fail(409, '该企业微信账号已绑定其他系统人员，请联系管理员');
  db.prepare(`INSERT INTO wecom_bindings (user_id, corp_id, wecom_user_id, created_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET corp_id = excluded.corp_id, wecom_user_id = excluded.wecom_user_id, created_at = excluded.created_at`)
    .run(userId, corpId, wecomUserId, now());
}

export function updateWecomBinding(db: DatabaseSync, req: Request, userId: number, value: unknown): void {
  if (value === undefined) return;
  if (typeof value !== 'string') fail(400, '企业微信成员账号格式不正确');
  const wecomUserId = value.trim();
  if (!wecomUserId) { db.prepare('DELETE FROM wecom_bindings WHERE user_id = ?').run(userId); return; }
  if (!isWecomUserId(wecomUserId)) fail(400, '请输入单个有效的企业微信成员账号，不能填写群发标识');
  const wecom = req.app.get('wecom') as WecomService | undefined;
  const existing = db.prepare('SELECT corp_id, wecom_user_id FROM wecom_bindings WHERE user_id = ?').get(userId) as { corp_id: string; wecom_user_id: string } | undefined;
  if (existing?.wecom_user_id === wecomUserId && (!wecom || existing.corp_id === wecom.config.corpId)) return;
  if (!wecom) fail(503, '企业微信尚未启用，请先完成服务端配置');
  bindWecomUser(db, userId, wecom.config.corpId, wecomUserId);
}
