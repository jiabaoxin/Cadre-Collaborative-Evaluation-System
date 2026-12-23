import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Download, KeyRound, Pencil, Plus, Power, Search, Trash2, Upload } from 'lucide-react';
import type { AuthUser, Department, Role } from '@cadre/shared';
import { ApiError, errorMessage, jsonBody, queryString, request } from '../../api';
import { useAuth } from '../../auth';
import { Button, Empty, ErrorState, Field, Input, Loading, Modal, PasswordInput, StatusBadge, Textarea, useToast } from '../../components/ui';

interface AdminUser extends AuthUser { isActive: boolean }
interface UserForm { name: string; phone: string; departmentId: string; position: string; role: Role; isActive: boolean; password: string }
const initialPassword = 'Tr123456#';
const blank: UserForm = { name: '', phone: '', departmentId: '', position: '', role: 'evaluator', isActive: true, password: initialPassword };
const template = `姓名,手机号,部门全路径,岗位,角色,初始密码\n张三,13900000000,天瑞/示例部门,部门负责人,evaluator,${initialPassword}`;

export default function Users() {
  const [users, setUsers] = useState<AdminUser[]>([]); const [departments, setDepartments] = useState<Department[]>([]);
  const [search, setSearch] = useState(''); const [appliedSearch, setAppliedSearch] = useState('');
  const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [reload, setReload] = useState(0);
  const [editing, setEditing] = useState<AdminUser | null>(null); const [modalOpen, setModalOpen] = useState(false); const [form, setForm] = useState<UserForm>(blank); const [saving, setSaving] = useState(false);
  const [resetUser, setResetUser] = useState<AdminUser | null>(null); const [resetPassword, setResetPassword] = useState(''); const [resetting, setResetting] = useState(false);
  const [importOpen, setImportOpen] = useState(false); const [csv, setCsv] = useState(''); const [importing, setImporting] = useState(false); const [importErrors, setImportErrors] = useState<string[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<AdminUser | null>(null); const [deleting, setDeleting] = useState(false);
  const { user: currentUser } = useAuth();
  const toast = useToast();
  useEffect(() => { request<{ items: Department[] }>('/api/admin/departments').then((result) => setDepartments(result.items)).catch((err) => toast(errorMessage(err), 'error')); }, [toast]);
  useEffect(() => {
    let active = true; setLoading(true); setError('');
    request<{ items: AdminUser[] }>(`/api/admin/users${queryString({ search: appliedSearch })}`).then((result) => { if (active) setUsers(result.items); }).catch((err) => { if (active) setError(errorMessage(err)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [appliedSearch, reload]);
  function openCreate() { setEditing(null); setForm(blank); setModalOpen(true); }
  function openEdit(user: AdminUser) { setEditing(user); setForm({ name: user.name, phone: user.phone, departmentId: user.departmentId ? String(user.departmentId) : '', position: user.position || '', role: user.role, isActive: user.isActive, password: '' }); setModalOpen(true); }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!/^1[3-9]\d{9}$/.test(form.phone)) { toast('请输入正确的手机号码', 'error'); return; }
    if (!editing && form.password.length < 8) { toast('初始密码至少 8 位', 'error'); return; }
    setSaving(true);
    try {
      const body = { name: form.name, phone: form.phone, departmentId: form.departmentId ? Number(form.departmentId) : null, position: form.position, role: form.role, isActive: form.isActive, ...(!editing ? { password: form.password } : {}) };
      await request(editing ? `/api/admin/users/${editing.id}` : '/api/admin/users', { method: editing ? 'PUT' : 'POST', body: jsonBody(body) });
      toast(editing ? '人员信息已更新' : '人员已新增'); setModalOpen(false); setReload((value) => value + 1);
    } catch (err) { toast(errorMessage(err), 'error'); }
    finally { setSaving(false); }
  }
  async function toggle(user: AdminUser) {
    try { await request(`/api/admin/users/${user.id}`, { method: 'PUT', body: jsonBody({ name: user.name, phone: user.phone, departmentId: user.departmentId, position: user.position, role: user.role, isActive: !user.isActive }) }); toast(user.isActive ? '人员已停用' : '人员已启用'); setReload((value) => value + 1); }
    catch (err) { toast(errorMessage(err), 'error'); }
  }
  async function reset() {
    if (!resetUser || resetPassword.length < 8) return; setResetting(true);
    try { await request(`/api/admin/users/${resetUser.id}/reset-password`, { method: 'POST', body: jsonBody({ password: resetPassword }) }); toast('密码已重置'); setResetUser(null); setResetPassword(''); }
    catch (err) { toast(errorMessage(err), 'error'); }
    finally { setResetting(false); }
  }
  async function removeUser() {
    if (!deleteTarget) return; setDeleting(true);
    try { await request(`/api/admin/users/${deleteTarget.id}`, { method: 'DELETE' }); toast('人员已删除'); setDeleteTarget(null); setReload((value) => value + 1); }
    catch (err) { toast(errorMessage(err), 'error'); }
    finally { setDeleting(false); }
  }
  function downloadTemplate() {
    const blob = new Blob([`\ufeff${template}`], { type: 'text/csv;charset=utf-8' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = '人员导入模板.csv'; a.click(); URL.revokeObjectURL(url);
  }
  async function importCsv() {
    if (!csv.trim()) return; setImporting(true); setImportErrors([]);
    try {
      const result = await request<{ imported?: number; errors?: Array<string | { row?: number; error?: string; message?: string }> }>('/api/admin/users/import', { method: 'POST', body: csv, headers: { 'Content-Type': 'text/csv;charset=utf-8' } });
      const errors = (result.errors || []).map((item) => typeof item === 'string' ? item : `第 ${item.row ?? '—'} 行：${item.error || item.message || '导入失败'}`);
      setImportErrors(errors); toast(`导入完成${result.imported !== undefined ? `，成功 ${result.imported} 人` : ''}`, errors.length ? 'info' : 'success'); setReload((value) => value + 1);
      if (!errors.length) { setImportOpen(false); setCsv(''); }
    } catch (err) {
      const details = err instanceof ApiError ? err.errors : undefined;
      setImportErrors(details?.length ? details.map((item) => typeof item === 'string' ? item : `第 ${item.row ?? item.line ?? '—'} 行：${item.error || item.message || '导入失败'}`) : [errorMessage(err)]);
    }
    finally { setImporting(false); }
  }
  return <div className="users-page"><section className="admin-page-title"><div><span className="eyebrow">PEOPLE</span><h1>人员管理</h1><p>维护评价人、所属部门与账号状态。</p></div><div className="title-actions"><Button variant="secondary" onClick={() => setImportOpen(true)}><Upload size={16} />CSV 导入</Button><Button onClick={openCreate}><Plus size={17} />新增人员</Button></div></section>
    <section className="card table-card"><form className="admin-filter-bar" onSubmit={(e) => { e.preventDefault(); setAppliedSearch(search.trim()); }}><div className="search-box"><Search size={17} /><Input aria-label="搜索人员" placeholder="搜索姓名、手机号或部门" value={search} onChange={(e) => setSearch(e.target.value)} /></div><Button variant="secondary" type="submit">查询</Button><div className="filter-spacer" /><span className="muted">共 {users.length} 人</span></form>{loading ? <Loading /> : error ? <ErrorState message={error} retry={() => setReload((value) => value + 1)} /> : users.length === 0 ? <Empty title="暂无人员" /> : <div className="table-scroll"><table className="data-table"><thead><tr><th>姓名</th><th>手机号</th><th>公司 / 部门</th><th>岗位</th><th>角色</th><th>状态</th><th>操作</th></tr></thead><tbody>{users.map((user) => <tr key={user.id}><td><strong>{user.name}</strong></td><td>{user.phone}</td><td>{user.company || '—'}<small className="table-subline">{user.departmentPath || user.departmentName || '未分配部门'}</small></td><td>{user.position || '—'}</td><td>{user.role === 'admin' ? '管理员' : '评价人'}</td><td><StatusBadge status={user.isActive ? 'active' : 'inactive'} /></td><td><div className="row-actions"><button className="icon-btn" title="编辑人员" aria-label={`编辑${user.name}`} onClick={() => openEdit(user)}><Pencil size={16} /></button><button className="icon-btn" title="重置密码" aria-label={`重置${user.name}的密码`} onClick={() => setResetUser(user)}><KeyRound size={16} /></button><button className="icon-btn" title={user.isActive ? '停用' : '启用'} aria-label={`${user.isActive ? '停用' : '启用'}${user.name}`} onClick={() => void toggle(user)}><Power size={16} /></button>{user.id !== currentUser?.id && <button className="icon-btn danger-icon" title="删除人员" aria-label={`删除${user.name}`} onClick={() => setDeleteTarget(user)}><Trash2 size={16} /></button>}</div></td></tr>)}</tbody></table></div>}</section>
    <Modal open={modalOpen} onClose={() => !saving && setModalOpen(false)} title={editing ? '编辑人员' : '新增人员'} footer={<><Button variant="secondary" onClick={() => setModalOpen(false)}>取消</Button><Button loading={saving} form="user-form" type="submit">保存</Button></>}><form id="user-form" className="modal-form" onSubmit={(e) => void save(e)}><div className="form-two"><Field label="姓名" required><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></Field><Field label="手机号" required><Input inputMode="numeric" maxLength={11} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value.replace(/\D/g, '') })} required /></Field></div><Field label="所属部门" required={form.role === 'evaluator'} hint={form.role === 'admin' ? '管理员可不设置部门' : undefined}><select className="input" value={form.departmentId} onChange={(e) => setForm({ ...form, departmentId: e.target.value })} required={form.role === 'evaluator'}><option value="">不设置部门（可选）</option>{departments.map((item) => <option key={item.id} value={item.id}>{item.fullPath}</option>)}</select></Field><div className="form-two"><Field label="岗位"><Input value={form.position} onChange={(e) => setForm({ ...form, position: e.target.value })} /></Field><Field label="角色"><select className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}><option value="evaluator">评价人</option><option value="admin">管理员</option></select></Field></div>{!editing && <Field label="初始密码" required hint={`至少 8 位，默认 ${initialPassword}`}><PasswordInput minLength={8} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></Field>}<label className="checkbox-label"><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />启用该账号</label></form></Modal>
    <Modal open={resetUser !== null} onClose={() => !resetting && setResetUser(null)} title={`重置 ${resetUser?.name || ''} 的密码`} footer={<><Button variant="secondary" onClick={() => setResetUser(null)}>取消</Button><Button disabled={resetPassword.length < 8} loading={resetting} onClick={() => void reset()}>确认重置</Button></>}><Field label="新密码" required hint="至少 8 位"><PasswordInput autoComplete="new-password" value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} /></Field><p className="form-note">重置后请通过安全方式告知本人，并建议其登录后尽快修改。</p></Modal>
    <Modal open={importOpen} onClose={() => !importing && setImportOpen(false)} title="CSV 批量导入人员" wide footer={<><Button variant="secondary" onClick={() => setImportOpen(false)}>关闭</Button><Button disabled={!csv.trim()} loading={importing} onClick={() => void importCsv()}><Upload size={16} />开始导入</Button></>}><div className="import-help"><p>CSV 表头：姓名、手机号、部门全路径、岗位、角色、初始密码。角色使用 evaluator 或 admin。</p><Button size="sm" variant="ghost" onClick={downloadTemplate}><Download size={15} />下载模板</Button></div><Field label="CSV 内容" hint="也可选择本地 UTF-8 CSV 文件"><Input type="file" accept=".csv,text/csv" onChange={(e) => { const file = e.target.files?.[0]; if (file) void file.text().then((text) => setCsv(text.replace(/^\ufeff/, ''))); }} /></Field><Textarea rows={9} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={template} />{importErrors.length > 0 && <div className="import-errors" role="alert"><strong>以下记录未能导入：</strong>{importErrors.map((item, index) => <p key={index}>{item}</p>)}</div>}</Modal>
    <Modal open={deleteTarget !== null} onClose={() => !deleting && setDeleteTarget(null)} title="确认删除人员？" footer={<><Button variant="secondary" disabled={deleting} onClick={() => setDeleteTarget(null)}>取消</Button><Button variant="danger" data-testid="confirm-delete-user" loading={deleting} onClick={() => void removeUser()}><Trash2 size={16} />确认删除</Button></>}><p>确定要删除人员 <strong>{deleteTarget?.name}</strong>（{deleteTarget?.phone}）吗？</p><p>删除后该账号将无法登录，且操作不可恢复。若该人员已有评价记录，系统会阻止删除，请改用“停用”。</p></Modal>
  </div>;
}
