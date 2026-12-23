import type { DatabaseSync } from 'node:sqlite';
import type { AuthUser } from '@cadre/shared';
import { userById } from './domain.js';
import { now } from './http.js';
import { bindWecomUser } from './wecomBinding.js';
import type { WecomService } from './wecom.js';

interface Binding { user_id: number; is_active: number }
const syncs = new WeakMap<WecomService, { nextAt: number; pending?: Promise<void> }>();

export async function resolveWecomAccount(db: DatabaseSync, service: WecomService, userId: number): Promise<string | null> {
  const existing = db.prepare('SELECT wecom_user_id FROM wecom_bindings WHERE user_id = ? AND corp_id = ?')
    .get(userId, service.config.corpId) as { wecom_user_id: string } | undefined;
  if (existing) return existing.wecom_user_id;
  const user = db.prepare('SELECT phone FROM users WHERE id = ? AND is_active = 1').get(userId) as { phone: string } | undefined;
  if (!user || !/^1\d{10}$/.test(user.phone)) return null;
  if (db.prepare('SELECT 1 FROM wecom_unmatched_mobiles WHERE corp_id=? AND phone=? AND retry_after>?').get(service.config.corpId, user.phone, now())) return null;
  const memberId = await service.userIdByMobile(user.phone);
  if (!memberId) {
    db.prepare('INSERT INTO wecom_unmatched_mobiles(corp_id,phone,retry_after) VALUES(?,?,?) ON CONFLICT(corp_id,phone) DO UPDATE SET retry_after=excluded.retry_after')
      .run(service.config.corpId, user.phone, new Date(Date.now() + 24 * 60 * 60_000).toISOString());
    return null;
  }
  db.prepare('DELETE FROM wecom_unmatched_mobiles WHERE corp_id=? AND phone=?').run(service.config.corpId, user.phone);
  bindWecomUser(db, userId, service.config.corpId, memberId);
  return memberId;
}

async function syncCadres(db: DatabaseSync, service: WecomService): Promise<void> {
  const previous = syncs.get(service);
  if (previous?.pending) return previous.pending;
  if (previous && previous.nextAt > Date.now()) return;
  const state: { nextAt: number; pending?: Promise<void> } = { nextAt: Date.now() + 5 * 60_000 };
  syncs.set(service, state);
  state.pending = (async () => {
    const users = db.prepare(`SELECT u.id FROM users u LEFT JOIN wecom_bindings b ON b.user_id = u.id AND b.corp_id = ?
      WHERE u.is_active = 1 AND u.role = 'evaluator' AND b.user_id IS NULL ORDER BY u.id`).all(service.config.corpId) as Array<{ id: number }>;
    // Stop after an API error rather than repeatedly querying a restricted directory.
    for (const user of users) {
      try { await resolveWecomAccount(db, service, Number(user.id)); }
      catch { break; }
    }
  })();
  try { await state.pending; } finally { state.pending = undefined; }
}

function localBinding(db: DatabaseSync, corpId: string, wecomUserId: string): Binding | undefined {
  return db.prepare(`SELECT b.user_id,u.is_active FROM wecom_bindings b JOIN users u ON u.id = b.user_id
    WHERE b.corp_id = ? AND b.wecom_user_id = ? COLLATE NOCASE`).get(corpId, wecomUserId) as Binding | undefined;
}

export async function identifyWecomMember(db: DatabaseSync, service: WecomService, wecomUserId: string): Promise<number> {
  let profile = { name: wecomUserId, mobile: '' };
  try { profile = await service.member(wecomUserId); } catch { /* A verified enterprise member can sign in even when profile fields are restricted. */ }
  const existing = localBinding(db, service.config.corpId, wecomUserId);
  if (!existing) {
    if (profile.mobile) {
      const candidate = db.prepare("SELECT id FROM users WHERE phone = ? AND is_active = 1 AND role = 'evaluator'").get(profile.mobile) as { id: number } | undefined;
      if (candidate && !db.prepare('SELECT 1 FROM wecom_bindings WHERE user_id = ?').get(candidate.id)) {
        try { bindWecomUser(db, Number(candidate.id), service.config.corpId, wecomUserId); } catch { /* An existing verified association wins. */ }
      }
    }
    if (!localBinding(db, service.config.corpId, wecomUserId)) await syncCadres(db, service);
  }
  db.prepare(`INSERT INTO wecom_members(corp_id,wecom_user_id,name,mobile,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(corp_id,wecom_user_id) DO UPDATE SET name=excluded.name,mobile=excluded.mobile,updated_at=excluded.updated_at`)
    .run(service.config.corpId, wecomUserId, profile.name, profile.mobile, now());
  return Number((db.prepare('SELECT id FROM wecom_members WHERE corp_id = ? AND wecom_user_id = ? COLLATE NOCASE')
    .get(service.config.corpId, wecomUserId) as { id: number }).id);
}

export function userForWecomMember(db: DatabaseSync, memberId: number): AuthUser | null {
  const member = db.prepare('SELECT * FROM wecom_members WHERE id = ?').get(memberId) as { id: number; corp_id: string; wecom_user_id: string; name: string; mobile: string } | undefined;
  if (!member) return null;
  const binding = localBinding(db, member.corp_id, member.wecom_user_id);
  if (binding?.is_active) return userById(db, Number(binding.user_id));
  return { id: -Number(member.id), name: member.name, phone: member.mobile, role: 'visitor', departmentId: null,
    departmentName: null, departmentPath: null, company: null, position: null, wecomUserId: member.wecom_user_id };
}
