import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { Download, KeyRound, Pencil, Plus, Power, RefreshCw, Search, Trash2, Upload, UsersRound } from 'lucide-react';
import type { AuthUser, Department, Role } from '@cadre/shared';
import { ApiError, errorMessage, jsonBody, queryString, request } from '../../api';
import { useAuth } from '../../auth';
import { Button, Empty, ErrorState, Field, Input, Loading, Modal, Pagination, PasswordInput, StatusBadge, Textarea, useToast } from '../../components/ui';

import PersonnelGroups from './PersonnelGroups';

interface AdminUser extends AuthUser { isActive: boolean; wecomUserId?: string | null; directoryManaged?: boolean; directoryStatus?: number; inGroup?: boolean }
interface DirectoryStatus { enabled: boolean; total: number; syncedAt: string | null; unmatched: Array<{ id: number; name: string }> }
interface UserForm { name: string; phone: string; departmentId: string; position: string; role: Role; isActive: boolean; password: string; wecomUserId: string }
const initialPassword = 'Tr123456#';
const blank: UserForm = { name: '', phone: '', departmentId: '', position: '', role: 'evaluator', isActive: true, password: initialPassword, wecomUserId: '' };
const template = `姓名,手机号,部门全路径,岗位,角色,初始密码\n张三,13900000000,天瑞/示例部门,部门负责人,evaluator,${initialPassword}`;

function DepartmentCombobox({ departments, value, disabled, onChange }: {
  departments: Department[]; value: string; disabled?: boolean; onChange: (value: string) => void;
}) {
  const selected = departments.find((item) => String(item.id) === value) || null;
  const [query, setQuery] = useState(selected?.fullPath || '');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const keyword = query.trim().toLowerCase();
  const matched = useMemo(() => departments.filter((item) => !keyword || item.fullPath.toLowerCase().includes(keyword)), [departments, keyword]);
  const choices = useMemo<Array<Department | null>>(() => keyword ? matched : [null, ...matched], [keyword, matched]);
  function choose(item: Department | null) {
    onChange(item ? String(item.id) : '');
    setQuery(item ? item.fullPath : '');
    setOpen(false); setActive(0);
  }
  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (disabled) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) { setOpen(true); setActive(0); return; }
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((current) => (current + step + choices.length) % Math.max(choices.length, 1));
    } else if (event.key === 'Enter' && open) {
      event.preventDefault();
      if (choices.length) choose(choices[Math.min(active, choices.length - 1)]);
    } else if (event.key === 'Escape' && open) {
      event.preventDefault(); setOpen(false); setQuery(selected?.fullPath || '');
    }
  }
  return <div className="dept-combobox" ref={wrapRef}>
    <input
      className="input" role="combobox" aria-expanded={open} aria-controls="department-options" aria-autocomplete="list"
      aria-label="所属部门" autoComplete="off" disabled={disabled}
      placeholder="输入关键词搜索部门（不选则留空）" value={query}
      onFocus={() => { if (!disabled) { setOpen(true); setActive(0); } }}
      onChange={(event) => { const next = event.target.value; setQuery(next); setOpen(true); setActive(0); if (next !== (selected?.fullPath || '')) onChange(''); }}
      onBlur={(event) => { if (!wrapRef.current?.contains(event.relatedTarget as Node)) { setOpen(false); setQuery(selected?.fullPath || ''); } }}
      onKeyDown={handleKeyDown}
    />
    {open && !disabled && <ul className="dept-options" id="department-options" role="listbox">
      {choices.map((item, index) => {
        const optionValue = item ? String(item.id) : '';
        return <li key={optionValue || 'none'} role="option" aria-selected={optionValue === value}
          className={`dept-option${index === active ? ' is-active' : ''}${optionValue === value ? ' is-selected' : ''}`}
          onMouseDown={(event) => { event.preventDefault(); choose(item); }}
          onMouseEnter={() => setActive(index)}>{item ? item.fullPath : '不设置部门（可选）'}</li>;
      })}
      {choices.length === 0 && <li className="dept-empty">没有匹配的部门</li>}
    </ul>}
  </div>;
}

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
  const [view, setView] = useState<'people' | 'groups'>('people');
  const [createGroupId, setCreateGroupId] = useState<number | null>(null);
  const [directory, setDirectory] = useState<DirectoryStatus | null>(null); const [syncing, setSyncing] = useState(false);
  const [page, setPage] = useState(1); const pageSize = 20;
  const managed = Boolean(editing?.directoryManaged);
  useEffect(() => { request<{ items: Department[] }>('/api/admin/departments').then((result) => setDepartments(result.items)).catch((err) => toast(errorMessage(err), 'error')); }, [toast, reload]);
  useEffect(() => { request<DirectoryStatus>('/api/admin/wecom-directory/status').then(setDirectory).catch((err) => toast(errorMessage(err), 'error')); }, [toast, reload]);
  useEffect(() => {
    let active = true; setLoading(true); setError('');
    request<{ items: AdminUser[] }>(`/api/admin/users${queryString({ search: appliedSearch })}`).then((result) => { if (active) { setUsers(result.items); setPage(1); } }).catch((err) => { if (active) setError(errorMessage(err)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [appliedSearch, reload, view]);
  function openCreate(groupId?: number) { setCreateGroupId(groupId ?? null); setEditing(null); setForm(blank); setModalOpen(true); }
  function openEdit(user: AdminUser) { setEditing(user); setForm({ name: user.name, phone: user.phone, departmentId: user.departmentId ? String(user.departmentId) : '', position: user.position || '', role: user.role, isActive: user.isActive, password: '', wecomUserId: user.wecomUserId || '' }); setModalOpen(true); }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!managed && form.phone && !/^1[3-9]\d{9}$/.test(form.phone)) { toast('请输入正确的手机号码', 'error'); return; }
    if (!managed && form.role === 'evaluator' && !form.departmentId) { toast('评价人必须选择所属部门', 'error'); return; }
    if (!editing && form.password.length < 8) { toast('初始密码至少 8 位', 'error'); return; }
    setSaving(true);
    try {
      const body = managed ? { role: form.role, isActive: form.isActive } : { name: form.name, phone: form.phone, departmentId: form.departmentId ? Number(form.departmentId) : null, position: form.position, role: form.role, isActive: form.isActive, wecomUserId: form.wecomUserId.trim(), ...(!editing ? { password: form.password, personnelGroupIds: createGroupId ? [createGroupId] : [] } : {}) };
      const result = await request<{ wecomMatch?: { status: string; message: string } }>(editing ? `/api/admin/users/${editing.id}` : '/api/admin/users', { method: editing ? 'PUT' : 'POST', body: jsonBody(body) });
      const unmatched = !editing && result.wecomMatch && result.wecomMatch.status !== 'matched';
      toast(unmatched ? result.wecomMatch!.message : editing ? '人员信息已更新' : '人员已新增', unmatched ? 'info' : 'success'); setModalOpen(false); setReload((value) => value + 1);
    } catch (err) { toast(errorMessage(err), 'error'); }
    finally { setSaving(false); }
  }
  async function toggle(user: AdminUser) {
    try { await request(`/api/admin/users/${user.id}`, { method: 'PUT', body: jsonBody({ isActive: !user.isActive }) }); toast(user.isActive ? '人员已停用' : '人员已启用'); setReload((value) => value + 1); }
    catch (err) { toast(errorMessage(err), 'error'); }
  }
  async function syncDirectory() {
    setSyncing(true);
    try {
      const result = await request<DirectoryStatus>('/api/admin/wecom-directory/sync', { method: 'POST' });
      setDirectory(result); setReload((value) => value + 1);
      toast(`已同步企业微信 ${result.total} 名成员${result.unmatched.length ? `，${result.unmatched.length} 名干部待核对` : ''}`, result.unmatched.length ? 'info' : 'success');
    } catch (err) { toast(errorMessage(err), 'error'); } finally { setSyncing(false); }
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
  return <div className="users-page"><section className="admin-page-title"><div><span className="eyebrow">PEOPLE</span><h1>人员管理</h1><p>全部人员与企业微信通讯录同步，干部名单通过人员组维护。</p></div><div className="title-actions">{directory?.enabled && <Button variant="secondary" loading={syncing} onClick={() => void syncDirectory()} data-testid="sync-wecom-directory"><RefreshCw size={16} />同步企业微信</Button>}<Button variant="secondary" onClick={() => setImportOpen(true)}><Upload size={16} />CSV 导入</Button><Button onClick={() => openCreate()}><Plus size={17} />新增人员</Button></div></section>
    <div className="segmented" role="tablist" aria-label="人员管理视图"><button role="tab" aria-selected={view === 'people'} className={view === 'people' ? 'active' : ''} onClick={() => setView('people')}>全部人员</button><button role="tab" aria-selected={view === 'groups'} className={view === 'groups' ? 'active' : ''} onClick={() => setView('groups')}><UsersRound size={16} />人员组</button></div>
    {directory?.enabled && <div className="directory-summary"><span>企业微信通讯录 <strong>{directory.total}</strong> 人{directory.syncedAt && ` · 最近同步 ${new Date(directory.syncedAt).toLocaleString('zh-CN', { hour12: false })}`}</span><small>姓名、部门、岗位以企业微信为准；角色与启用状态可在本系统设置；手机号未提供时不影响登录和通知。</small>{directory.unmatched.length > 0 && <small className="number-amber">待核对干部：{directory.unmatched.map((person) => person.name).join('、')}。可编辑原干部记录中的企业微信成员账号。</small>}</div>}
    {view === 'groups' ? <PersonnelGroups reloadToken={reload} onEditUser={openEdit} onCreateUser={openCreate} /> : <section className="card table-card"><form className="admin-filter-bar" onSubmit={(e) => { e.preventDefault(); setAppliedSearch(search.trim()); }}><div className="search-box"><Search size={17} /><Input aria-label="搜索人员" placeholder="搜索姓名、手机号或部门" value={search} onChange={(e) => setSearch(e.target.value)} /></div><Button variant="secondary" type="submit">查询</Button><div className="filter-spacer" /><span className="muted">共 {users.length} 人</span></form>{loading ? <Loading /> : error ? <ErrorState message={error} retry={() => setReload((value) => value + 1)} /> : users.length === 0 ? <Empty title="暂无人员" /> : <div className="table-scroll"><table className="data-table"><thead><tr><th>姓名</th><th>手机号</th><th>公司 / 部门</th><th>岗位</th><th>角色</th><th>企业微信</th><th>状态</th><th>操作</th></tr></thead><tbody>{users.slice((page - 1) * pageSize, page * pageSize).map((user) => <tr key={user.id}><td><strong>{user.name}</strong></td><td>{user.phone || <span className="muted">未提供</span>}</td><td>{user.company || '—'}<small className="table-subline">{user.departmentPath || user.departmentName || '未分配部门'}</small></td><td>{user.position || '—'}</td><td>{user.role === 'admin' ? <span className="badge badge-blue">管理员</span> : user.role === 'evaluator' && user.inGroup !== false ? <span className="badge badge-green">评价人</span> : <span className="badge">普通成员</span>}</td><td>{user.wecomUserId ? <><span className="number-green">{user.directoryManaged ? '已同步' : '已绑定'}</span><small className="table-subline">{user.wecomUserId}</small></> : <span className="muted">未绑定</span>}</td><td><StatusBadge status={user.isActive ? 'active' : 'inactive'} /></td><td>{user.id < 0 ? <Button variant="ghost" size="sm" onClick={() => setView('groups')}>管理人员组</Button> : <div className="row-actions"><button className="icon-btn" title="编辑人员" aria-label={`编辑${user.name}`} onClick={() => openEdit(user)}><Pencil size={16} /></button>{!user.directoryManaged && <button className="icon-btn" title="重置密码" aria-label={`重置${user.name}的密码`} onClick={() => setResetUser(user)}><KeyRound size={16} /></button>}<button className="icon-btn" title={user.isActive ? '停用' : '启用'} aria-label={`${user.isActive ? '停用' : '启用'}${user.name}`} onClick={() => void toggle(user)}><Power size={16} /></button>{!user.directoryManaged && user.id !== currentUser?.id && <button className="icon-btn danger-icon" title="删除人员" aria-label={`删除${user.name}`} onClick={() => setDeleteTarget(user)}><Trash2 size={16} /></button>}</div>}</td></tr>)}</tbody></table></div>}{!loading && !error && users.length > 0 && <Pagination page={page} pageSize={pageSize} total={users.length} onPageChange={setPage} />}</section>}
    <Modal open={modalOpen} onClose={() => !saving && setModalOpen(false)} title={editing ? '编辑人员' : '新增人员'} footer={<><Button variant="secondary" onClick={() => setModalOpen(false)}>取消</Button><Button loading={saving} form="user-form" type="submit">保存</Button></>}><form id="user-form" className="modal-form" onSubmit={(e) => void save(e)}>{managed && <p className="form-note">该人员姓名、手机号、部门、岗位由企业微信维护，修改后请先在企业微信更新并点击“同步企业微信”；角色和启用状态可在本系统直接设置，切换角色后该人员需重新登录进入对应界面。</p>}<div className="form-two"><Field label="姓名" required><Input disabled={managed} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></Field><Field label="手机号" hint="选填"><Input disabled={managed} placeholder={managed ? '企业微信未提供' : '选填'} inputMode="numeric" maxLength={11} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value.replace(/\D/g, '') })} /></Field></div><Field label="所属部门" required={form.role === 'evaluator'} hint={form.role === 'admin' ? '管理员可不设置部门；输入关键词可搜索部门' : '输入关键词可搜索部门'}><DepartmentCombobox departments={departments} value={form.departmentId} disabled={managed} onChange={(departmentId) => setForm((current) => ({ ...current, departmentId }))} /></Field><div className="form-two"><Field label="岗位"><Input disabled={managed} value={form.position} onChange={(e) => setForm({ ...form, position: e.target.value })} /></Field><Field label="角色"><select className="input" data-testid="user-role-select" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as Role })}><option value="evaluator">评价人</option><option value="admin">管理员</option></select></Field></div><Field label="企业微信成员账号" hint="填写企业微信通讯录中的成员账号；留空时按干部手机号自动匹配。"><Input disabled={managed} maxLength={128} autoComplete="off" placeholder="例如 zhangsan（可选）" value={form.wecomUserId} onChange={(e) => setForm({ ...form, wecomUserId: e.target.value })} /></Field>{!editing && <Field label="初始密码" required hint={`至少 8 位，默认 ${initialPassword}`}><PasswordInput minLength={8} autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required /></Field>}<label className="checkbox-label"><input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />启用该账号</label></form></Modal>
    <Modal open={resetUser !== null} onClose={() => !resetting && setResetUser(null)} title={`重置 ${resetUser?.name || ''} 的密码`} footer={<><Button variant="secondary" onClick={() => setResetUser(null)}>取消</Button><Button disabled={resetPassword.length < 8} loading={resetting} onClick={() => void reset()}>确认重置</Button></>}><Field label="新密码" required hint="至少 8 位"><PasswordInput autoComplete="new-password" value={resetPassword} onChange={(e) => setResetPassword(e.target.value)} /></Field><p className="form-note">重置后请通过安全方式告知本人，并建议其登录后尽快修改。</p></Modal>
    <Modal open={importOpen} onClose={() => !importing && setImportOpen(false)} title="CSV 批量导入人员" wide footer={<><Button variant="secondary" onClick={() => setImportOpen(false)}>关闭</Button><Button disabled={!csv.trim()} loading={importing} onClick={() => void importCsv()}><Upload size={16} />开始导入</Button></>}><div className="import-help"><p>CSV 表头：姓名、手机号、部门全路径、岗位、角色、初始密码。角色使用 evaluator 或 admin。</p><Button size="sm" variant="ghost" onClick={downloadTemplate}><Download size={15} />下载模板</Button></div><Field label="CSV 内容" hint="也可选择本地 UTF-8 CSV 文件"><Input type="file" accept=".csv,text/csv" onChange={(e) => { const file = e.target.files?.[0]; if (file) void file.text().then((text) => setCsv(text.replace(/^\ufeff/, ''))); }} /></Field><Textarea rows={9} value={csv} onChange={(e) => setCsv(e.target.value)} placeholder={template} />{importErrors.length > 0 && <div className="import-errors" role="alert"><strong>以下记录未能导入：</strong>{importErrors.map((item, index) => <p key={index}>{item}</p>)}</div>}</Modal>
    <Modal open={deleteTarget !== null} onClose={() => !deleting && setDeleteTarget(null)} title="确认删除人员？" footer={<><Button variant="secondary" disabled={deleting} onClick={() => setDeleteTarget(null)}>取消</Button><Button variant="danger" data-testid="confirm-delete-user" loading={deleting} onClick={() => void removeUser()}><Trash2 size={16} />确认删除</Button></>}><p>确定要删除人员 <strong>{deleteTarget?.name}</strong>（{deleteTarget?.phone || '未填写手机号'}）吗？</p><p>删除后该账号将无法登录，且操作不可恢复。若该人员已有评价记录，系统会阻止删除，请改用“停用”。</p></Modal>
  </div>;
}
