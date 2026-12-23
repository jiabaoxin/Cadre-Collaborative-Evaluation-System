import type { DatabaseSync } from 'node:sqlite';
import { periodById, tasksForUser } from './domain.js';
import { HttpError, now } from './http.js';
import { periodParticipants } from './participants.js';
import { resolveWecomAccount } from './wecomAccounts.js';
import type { WecomService } from './wecom.js';

interface Notice { id: number; period_id: number; user_id: number; attempts: number }

export function wecomNotificationsEnabled(db: DatabaseSync): boolean {
  const setting = db.prepare("SELECT value FROM settings WHERE key='wecom_notifications_enabled'").get() as { value: string } | undefined;
  return setting ? setting.value === 'true' : true;
}

export function saveWecomNotificationsEnabled(db: DatabaseSync, enabled: boolean): number {
  db.prepare("INSERT INTO settings(key,value) VALUES('wecom_notifications_enabled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(enabled));
  if (enabled) return 0;
  return Number(db.prepare("UPDATE wecom_notifications SET status='cancelled',error='管理员已关闭企业微信通知，本条通知不再发送',updated_at=? WHERE status IN ('pending','sending','failed')").run(now()).changes);
}

export function queuePeriodNotices(db: DatabaseSync, periodId: number, enabled: boolean): void {
  const insert = db.prepare(`INSERT OR IGNORE INTO wecom_notifications(period_id,user_id,status,error,available_at,updated_at)
    VALUES(?,?,?,?,?,?)`);
  const timestamp = now();
  const optedIn = wecomNotificationsEnabled(db);
  for (const person of periodParticipants(db, periodId)) insert.run(periodId, person.id, !optedIn ? 'cancelled' : enabled ? 'pending' : 'disabled',
    optedIn ? '' : '管理员已关闭企业微信通知，本周期未发送开启通知', timestamp, timestamp);
}

export async function dispatchPeriodNotices(db: DatabaseSync, service: WecomService, periodId?: number): Promise<void> {
  if (!wecomNotificationsEnabled(db)) return;
  const timestamp = now();
  const leaseExpired = new Date(Date.now() - 120_000).toISOString();
  db.prepare("UPDATE wecom_notifications SET status='failed',available_at=?,error='上次发送未完成，将重新确认发送' WHERE status='sending' AND updated_at < ?")
    .run(timestamp, leaseExpired);
  const rows = db.prepare(`SELECT id,period_id,user_id,attempts FROM wecom_notifications
    WHERE status IN ('pending','failed') AND attempts < 3 AND available_at <= ? ${periodId === undefined ? '' : 'AND period_id = ?'}
    ORDER BY id LIMIT 200`).all(...(periodId === undefined ? [timestamp] : [timestamp, periodId])) as unknown as Notice[];
  let position = 0;
  async function worker() {
    while (position < rows.length) {
      if (!wecomNotificationsEnabled(db)) return;
      const notice = rows[position++];
      const claimed = db.prepare("UPDATE wecom_notifications SET status='sending',attempts=attempts+1,updated_at=? WHERE id=? AND status IN ('pending','failed') AND attempts < 3 AND available_at <= ?")
        .run(now(), notice.id, timestamp);
      if (!claimed.changes) continue;
      try {
        const period = periodById(db, Number(notice.period_id));
        const active = db.prepare('SELECT 1 FROM users WHERE id=? AND is_active=1').get(notice.user_id);
        if (period.status !== 'open' || !active) {
          db.prepare("UPDATE wecom_notifications SET status='cancelled',error='周期已关闭或人员已停用',updated_at=? WHERE id=?").run(now(), notice.id);
          continue;
        }
        const recipient = await resolveWecomAccount(db, service, Number(notice.user_id));
        if (!wecomNotificationsEnabled(db) || !db.prepare("SELECT 1 FROM wecom_notifications WHERE id=? AND status='sending'").get(notice.id)) continue;
        if (!recipient) {
          db.prepare("UPDATE wecom_notifications SET status='unbound',error='未匹配到企业微信成员账号，请检查手机号或手动设置成员账号',updated_at=? WHERE id=?").run(now(), notice.id);
          continue;
        }
        const remaining = tasksForUser(db, period.id, Number(notice.user_id)).filter((task) => task.status !== 'submitted').length;
        if (!remaining) {
          db.prepare("UPDATE wecom_notifications SET status='cancelled',error='已无待完成任务',updated_at=? WHERE id=?").run(now(), notice.id);
          continue;
        }
        await service.sendPeriodOpened(recipient, period, remaining);
        db.prepare("UPDATE wecom_notifications SET status='sent',error='',sent_at=?,updated_at=? WHERE id=?").run(now(), now(), notice.id);
      } catch (error) {
        const message = error instanceof HttpError ? error.message : '企业微信通知发送失败，请稍后重试';
        db.prepare("UPDATE wecom_notifications SET status='failed',error=?,available_at=?,updated_at=? WHERE id=? AND status='sending'")
          .run(message, new Date(Date.now() + 60_000).toISOString(), now(), notice.id);
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
}

export function notificationSummary(db: DatabaseSync, periodId: number) {
  const rows = db.prepare('SELECT status,COUNT(*) AS n FROM wecom_notifications WHERE period_id=? GROUP BY status').all(periodId) as unknown as Array<{ status: string; n: number }>;
  const counts = new Map(rows.map((row) => [row.status, Number(row.n)]));
  return { total: rows.reduce((sum, row) => sum + Number(row.n), 0), sent: counts.get('sent') ?? 0,
    pending: (counts.get('pending') ?? 0) + (counts.get('sending') ?? 0), failed: counts.get('failed') ?? 0,
    unbound: counts.get('unbound') ?? 0, disabled: counts.get('disabled') ?? 0, cancelled: counts.get('cancelled') ?? 0 };
}

export function startNotificationWorker(db: DatabaseSync, service: WecomService): () => Promise<void> {
  let active: Promise<void> | undefined;
  let stopped = false;
  const tick = () => {
    if (stopped || active) return;
    active = dispatchPeriodNotices(db, service).catch(() => { console.error('企业微信通知队列处理失败，将在下次检查时继续'); }).finally(() => { active = undefined; });
  };
  const timer = setInterval(tick, 30_000); timer.unref(); tick();
  return async () => { stopped = true; clearInterval(timer); await active; };
}
