import { useEffect, useState } from 'react';
import { ArrowLeft, ChevronRight, Pencil, Plus, Trash2, UsersRound } from 'lucide-react';
import type { PersonnelGroup } from '@cadre/shared';
import { errorMessage, jsonBody, request } from '../../api';
import PersonnelPicker, { usePersonnelOptions } from '../../components/PersonnelPicker';
import type { CadreUser } from '../../components/PersonnelPicker';
import { Button, Empty, ErrorState, Field, Input, Loading, Modal, StatusBadge, Textarea, useToast } from '../../components/ui';

interface Props { reloadToken: number; onEditUser: (user: CadreUser) => void; onCreateUser: (groupId: number) => void }
interface GroupForm { id?: number; name: string; description: string; isActive: boolean; memberIds: number[] }
const blank: GroupForm = { name: '', description: '', isActive: true, memberIds: [] };

export default function PersonnelGroups({ reloadToken, onEditUser, onCreateUser }: Props) {
  const options = usePersonnelOptions(reloadToken, true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<{ group: PersonnelGroup; members: CadreUser[] } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [version, setVersion] = useState(0);
  const [form, setForm] = useState<GroupForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const toast = useToast();
  useEffect(() => {
    if (selectedId === null) { setDetail(null); return; }
    let active = true; setDetailLoading(true); setDetailError('');
    request<{ group: PersonnelGroup; members: CadreUser[] }>(`/api/admin/personnel-groups/${selectedId}`)
      .then((result) => { if (active) setDetail(result); }).catch((err) => { if (active) setDetailError(errorMessage(err)); })
      .finally(() => { if (active) setDetailLoading(false); });
    return () => { active = false; };
  }, [selectedId, reloadToken, version]);
  async function save() {
    if (!form || !form.name.trim()) return;
    setSaving(true);
    try {
      const result = await request<{ group: PersonnelGroup }>(form.id ? `/api/admin/personnel-groups/${form.id}` : '/api/admin/personnel-groups',
        { method: form.id ? 'PUT' : 'POST', body: jsonBody({ ...form, name: form.name.trim() }) });
      toast('人员组已保存'); setForm(null); setSelectedId(result.group.id); setVersion((value) => value + 1); options.refresh();
    } catch (err) { toast(errorMessage(err), 'error'); } finally { setSaving(false); }
  }
  async function removeGroup() {
    if (!form?.id) return; setDeleting(true);
    try {
      await request(`/api/admin/personnel-groups/${form.id}`, { method: 'DELETE' });
      toast('人员组已删除'); setDeleteOpen(false); setForm(null); setSelectedId(null); setVersion((value) => value + 1); options.refresh();
    } catch (err) { toast(errorMessage(err), 'error'); }
    finally { setDeleting(false); }
  }
  const editGroup = () => { if (detail) setForm({ ...detail.group, memberIds: [...detail.group.memberIds] }); };
  return <section className="personnel-groups-panel">
    {selectedId === null ? <>
      <div className="group-panel-heading"><div><h2>人员组</h2><p>按业务需要维护人员名单，新建评价周期时可按组选择参与成员。</p></div><Button onClick={() => setForm({ ...blank, memberIds: [] })} data-testid="create-personnel-group"><Plus size={16} />新建人员组</Button></div>
      {options.loading ? <Loading /> : options.error ? <ErrorState message={options.error} retry={options.refresh} /> : options.groups.length === 0 ? <Empty title="暂无人员组" description="新建一个人员组，再选择该组的干部成员。" /> : <div className="personnel-group-grid">{options.groups.map((group) => <button className={`personnel-group-card${group.isActive ? '' : ' inactive'}`} key={group.id} onClick={() => setSelectedId(group.id)} data-testid={`open-personnel-group-${group.id}`}>
        <span className="group-card-icon"><UsersRound size={24} /></span><span className="group-card-copy"><strong>{group.name}</strong><small>{group.description || '点击查看和维护成员'}</small><span>{group.memberCount} 名成员 · {group.isActive ? '已启用' : '已停用'}</span></span><ChevronRight size={20} />
      </button>)}</div>}
    </> : <>
      <Button variant="ghost" size="sm" onClick={() => setSelectedId(null)}><ArrowLeft size={16} />返回人员组</Button>
      {detailLoading ? <Loading /> : detailError ? <ErrorState message={detailError} retry={() => setVersion((value) => value + 1)} /> : detail && <>
        <div className="group-panel-heading"><div><h2><UsersRound size={22} />{detail.group.name}<StatusBadge status={detail.group.isActive ? 'active' : 'inactive'} /></h2><p>{detail.group.description || '维护该组的干部成员。'} · 共 {detail.members.length} 人</p></div><div className="title-actions"><Button variant="secondary" onClick={editGroup} data-testid="edit-personnel-group"><Pencil size={16} />管理组与成员</Button><Button onClick={() => onCreateUser(detail.group.id)}><Plus size={16} />新增人员到此组</Button></div></div>
        <section className="card table-card">{detail.members.length === 0 ? <Empty title="该组暂无成员" description="点击“管理组与成员”选择已有干部，或新增人员到此组。" /> : <div className="table-scroll"><table className="data-table"><thead><tr><th>姓名</th><th>手机号</th><th>公司 / 部门</th><th>岗位</th><th>状态</th><th>操作</th></tr></thead><tbody>{detail.members.map((user) => <tr key={user.id}><td><strong>{user.name}</strong></td><td>{user.phone}</td><td>{user.company}<small className="table-subline">{user.departmentPath}</small></td><td>{user.position || '—'}</td><td><StatusBadge status={user.isActive ? 'active' : 'inactive'} /></td><td><Button variant="ghost" size="sm" onClick={() => onEditUser(user)}><Pencil size={15} />编辑人员</Button></td></tr>)}</tbody></table></div>}</section>
      </>}
    </>}
    <Modal open={form !== null} onClose={() => !saving && setForm(null)} title={form?.id ? '管理人员组与成员' : '新建人员组'} wide footer={<>{form?.id && <Button data-testid="delete-personnel-group" variant="ghost" className="danger-ghost modal-footer-delete" onClick={() => setDeleteOpen(true)}><Trash2 size={15} />删除人员组</Button>}<Button variant="secondary" onClick={() => setForm(null)}>取消</Button><Button loading={saving} disabled={!form?.name.trim()} onClick={() => void save()} data-testid="save-personnel-group">保存人员组</Button></>}>
      {form && <div className="modal-form"><Field label="人员组名称" required><Input aria-label="人员组名称" maxLength={100} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="例如：公司干部、生产管理人员" /></Field>
        <Field label="人员组说明"><Textarea rows={2} maxLength={1000} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></Field>
        {options.error ? <ErrorState message={options.error} retry={options.refresh} /> : options.loading ? <Loading /> : <PersonnelPicker users={options.users} selected={form.memberIds} onChange={(memberIds) => setForm({ ...form, memberIds })} />}
        <label className="checkbox-label"><input type="checkbox" checked={form.isActive} onChange={(event) => setForm({ ...form, isActive: event.target.checked })} />启用此人员组</label><p className="form-note">人员组可以交叉包含同一成员；修改组成员不会改变已开启周期的参与名单。</p>
      </div>}
    </Modal>
    <Modal open={deleteOpen} onClose={() => !deleting && setDeleteOpen(false)} title="删除人员组" footer={<><Button variant="secondary" disabled={deleting} onClick={() => setDeleteOpen(false)}>取消</Button><Button variant="danger" data-testid="confirm-delete-personnel-group" loading={deleting} onClick={() => void removeGroup()}><Trash2 size={16} />确认删除</Button></>}>
      <p>确定要删除人员组 <strong>{form?.name}</strong> 吗？</p>
      <p>删除后该组将无法在新建周期时选择，组内成员账号和历史周期参与名单不受影响，操作不可恢复。</p>
    </Modal>
  </section>;
}
