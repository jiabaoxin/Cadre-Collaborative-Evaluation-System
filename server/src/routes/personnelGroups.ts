import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { PersonnelGroup } from '@cadre/shared';
import { requireAdmin } from '../auth.js';
import { transaction } from '../db.js';
import { audit, bodyObject, fail, now, requiredId, text } from '../http.js';
import { adminUser, cadreFromDirectory } from '../wecomDirectory.js';

function groupById(db: DatabaseSync, id: number): PersonnelGroup {
  const row = db.prepare('SELECT * FROM personnel_groups WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) fail(404, '人员组不存在');
  const members = db.prepare('SELECT user_id FROM personnel_group_members WHERE group_id = ? ORDER BY user_id').all(id) as Array<{ user_id: number }>;
  return { id: Number(row.id), name: String(row.name), description: String(row.description), isActive: Boolean(row.is_active),
    memberIds: members.map((member) => Number(member.user_id)), memberCount: members.length };
}

function saveMembers(db: DatabaseSync, groupId: number, value: unknown): void {
  if (!Array.isArray(value) || value.length > 2000 || value.some((id) => !Number.isSafeInteger(id) || id === 0)) fail(400, '人员组成员格式不正确');
  const ids = [...new Set(value.map((id: number) => id < 0 ? cadreFromDirectory(db, -id) : id))];
  const allowed = db.prepare("SELECT id FROM users WHERE id = ? AND role = 'evaluator'");
  if (ids.some((id) => !allowed.get(id))) fail(400, '人员组只能选择干部名单中的评价人');
  db.prepare('DELETE FROM personnel_group_members WHERE group_id = ?').run(groupId);
  const insert = db.prepare('INSERT INTO personnel_group_members(group_id,user_id) VALUES(?,?)');
  for (const id of ids) insert.run(groupId, id);
}

export function createPersonnelGroupsRouter(db: DatabaseSync) {
  const router = Router();
  router.use(requireAdmin);
  router.get('/personnel-groups', (_req, res) => {
    const rows = db.prepare('SELECT id FROM personnel_groups ORDER BY is_active DESC,id').all() as Array<{ id: number }>;
    res.json({ items: rows.map((row) => groupById(db, Number(row.id))) });
  });
  router.get('/personnel-groups/:id', (req, res) => {
    const id = requiredId(req.params.id, '人员组ID'); const group = groupById(db, id);
    const rows = db.prepare(`SELECT u.*,d.name AS department_name,d.full_path AS department_path,d.company,b.wecom_user_id
      FROM personnel_group_members m JOIN users u ON u.id = m.user_id LEFT JOIN departments d ON d.id = u.department_id
      LEFT JOIN wecom_bindings b ON b.user_id = u.id WHERE m.group_id = ? ORDER BY u.is_active DESC,d.sort_order,u.id`).all(id) as Array<Record<string, unknown>>;
    res.json({ group, members: rows.map((row) => adminUser(db, row)) });
  });
  router.post('/personnel-groups', (req, res) => {
    const body = bodyObject(req); const name = text(body.name, '人员组名称', { required: true, max: 100 });
    if (body.isActive !== undefined && typeof body.isActive !== 'boolean') fail(400, '启停状态格式不正确');
    const id = transaction(db, () => {
      const result = db.prepare('INSERT INTO personnel_groups(name,description,is_active,created_at,updated_at) VALUES(?,?,?,?,?)')
        .run(name, text(body.description, '人员组说明', { max: 1000 }), body.isActive === false ? 0 : 1, now(), now());
      const id = Number(result.lastInsertRowid); saveMembers(db, id, body.memberIds ?? []); return id;
    });
    audit(db, req, '新增人员组', 'personnel_group', id, { name });
    res.status(201).json({ group: groupById(db, id) });
  });
  router.put('/personnel-groups/:id', (req, res) => {
    const id = requiredId(req.params.id, '人员组ID'); const old = groupById(db, id); const body = bodyObject(req);
    transaction(db, () => {
      db.prepare('UPDATE personnel_groups SET name=?,description=?,is_active=?,updated_at=? WHERE id=?')
        .run(body.name === undefined ? old.name : text(body.name, '人员组名称', { required: true, max: 100 }),
          body.description === undefined ? old.description : text(body.description, '人员组说明', { max: 1000 }),
          body.isActive === undefined ? (old.isActive ? 1 : 0) : body.isActive === true ? 1 : body.isActive === false ? 0 : fail(400, '启停状态格式不正确'), now(), id);
      if (body.memberIds !== undefined) saveMembers(db, id, body.memberIds);
    });
    audit(db, req, '修改人员组', 'personnel_group', id);
    res.json({ group: groupById(db, id) });
  });
  router.delete('/personnel-groups/:id', (req, res) => {
    const id = requiredId(req.params.id, '人员组ID'); const group = groupById(db, id);
    db.prepare('DELETE FROM personnel_groups WHERE id = ?').run(id);
    audit(db, req, '删除人员组', 'personnel_group', id, { name: group.name });
    res.json({ message: '人员组已删除，人员账号和历史周期名单不受影响' });
  });
  return router;
}
