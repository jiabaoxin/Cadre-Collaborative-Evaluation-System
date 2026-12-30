import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { BellRing, CheckCircle2, FileEdit, Lock, Plus, Trash2 } from 'lucide-react';
import { LEVELS } from '@cadre/shared';
import type { EvaluationItem, Period, PeriodParticipant, NotificationSettings } from '@cadre/shared';
import { errorMessage, formatDate, jsonBody, request } from '../../api';
import { Badge, Button, Empty, ErrorState, Field, Input, Loading, Modal, StatusBadge, useToast } from '../../components/ui';
import PersonnelPicker, { usePersonnelOptions } from '../../components/PersonnelPicker';
import type { CadreUser } from '../../components/PersonnelPicker';
import DateTimePicker from '../../components/DateTimePicker';
import PeriodNotifications from './PeriodNotifications';
import type { NotificationStats } from './PeriodNotifications';
import NotificationSettingsPanel from './NotificationSettingsPanel';
import PeriodItemsEditor, { defaultPeriodItems } from './PeriodItemsEditor';
import type { EvaluationItemLibraryEntry } from './PeriodItemsEditor';
import { useAdmin } from './AdminShell';

interface PeriodForm { name: string; year: string; quarter: string; startAt: string; endAt: string; allowSameDepartment: boolean }
interface PeriodWithItems extends Period { items?: EvaluationItem[] }
const now = new Date();
const blankPeriod: PeriodForm = { name: `${now.getFullYear()}年第一季度`, year: String(now.getFullYear()), quarter: '1', startAt: '', endAt: '', allowSameDepartment: false };
type Action = { period: Period; type: 'open' | 'close' | 'publish' | 'unpublish' } | null;

function validItems(items: EvaluationItem[]): boolean {
  return items.length >= 1 && items.length <= 10 && items.every((item) => item.title.trim() && item.shortTitle.trim() && LEVELS.every((level) => item.anchors[level.key].trim()));
}
function toDateTimeInput(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 19);
}
function periodToForm(period: Period): PeriodForm {
  return { name: period.name, year: String(period.year), quarter: String(period.quarter), startAt: toDateTimeInput(period.startAt), endAt: toDateTimeInput(period.endAt), allowSameDepartment: period.allowSameDepartment ?? false };
}

export default function Periods() {
  const { periods, reloadPeriods, setPeriodId } = useAdmin();
  const [createOpen, setCreateOpen] = useState(false); const [form, setForm] = useState<PeriodForm>(blankPeriod); const [saving, setSaving] = useState(false);
  const [periodItems, setPeriodItems] = useState<EvaluationItem[]>([]);
  const [library, setLibrary] = useState<EvaluationItemLibraryEntry[]>([]); const [libraryLoading, setLibraryLoading] = useState(true); const [libraryError, setLibraryError] = useState('');
  const [editingPeriod, setEditingPeriod] = useState<PeriodWithItems | null>(null); const [editItems, setEditItems] = useState<EvaluationItem[]>([]); const [editForm, setEditForm] = useState<PeriodForm>(blankPeriod); const [editorLoading, setEditorLoading] = useState(false);
  const [action, setAction] = useState<Action>(null); const toast = useToast();
  const [deletePeriodTarget, setDeletePeriodTarget] = useState<Period | null>(null); const [deletingPeriod, setDeletingPeriod] = useState(false);
  const personnel = usePersonnelOptions();
  const [participantIds, setParticipantIds] = useState<number[]>([]);
  const [groupIds, setGroupIds] = useState<number[]>([]);
  const [editParticipantIds, setEditParticipantIds] = useState<number[]>([]);
  const [editGroupIds, setEditGroupIds] = useState<number[]>([]);
  const [originalParticipants, setOriginalParticipants] = useState<PeriodParticipant[]>([]);
  const [noticePeriod, setNoticePeriod] = useState<Period | null>(null);
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings | null>(null);

  const loadLibrary = useCallback(async () => {
    setLibraryLoading(true); setLibraryError('');
    try { const result = await request<{ items: EvaluationItemLibraryEntry[] }>('/api/admin/evaluation-items'); setLibrary(result.items); }
    catch (err) { setLibraryError(errorMessage(err)); }
    finally { setLibraryLoading(false); }
  }, []);
  useEffect(() => { void loadLibrary(); }, [loadLibrary]);

  function openCreate() {
    const defaultGroup = personnel.groups.find((group) => group.name === '干部人员名单' && group.isActive) ?? personnel.groups.find((group) => group.isActive);
    const eligible = personnel.users.filter((user) => user.isActive && user.departmentActive !== false).map((user) => user.id);
    setGroupIds(defaultGroup ? [defaultGroup.id] : []);
    setParticipantIds(defaultGroup ? defaultGroup.memberIds.filter((id) => eligible.includes(id)) : eligible);
    setForm(blankPeriod); setPeriodItems(defaultPeriodItems(library)); setCreateOpen(true);
  }
  async function create(event: FormEvent) {
    event.preventDefault();
    if (!validItems(periodItems)) { toast('请配置 1–10 个评价项，并完整填写名称、短名称和四档锚点', 'error'); return; }
    if (!participantIds.length) { toast('请选择本期参与评价的人员', 'error'); return; }
    if (!form.startAt || !form.endAt || !Number.isFinite(Date.parse(form.startAt)) || !Number.isFinite(Date.parse(form.endAt))) { toast('请填写有效的开始和结束时间', 'error'); return; }
    if (Date.parse(form.endAt) <= Date.parse(form.startAt)) { toast('结束时间必须晚于开始时间', 'error'); return; }
    setSaving(true);
    try {
      await request<{ period: PeriodWithItems }>('/api/admin/periods', { method: 'POST', body: jsonBody({ name: form.name, year: Number(form.year), quarter: Number(form.quarter), startAt: new Date(form.startAt).toISOString(), endAt: new Date(form.endAt).toISOString(), allowSameDepartment: form.allowSameDepartment, items: periodItems, participantIds, personnelGroupIds: groupIds }) });
      toast('周期及其表单内容已创建'); setCreateOpen(false); await reloadPeriods();
    } catch (err) { toast(errorMessage(err), 'error'); } finally { setSaving(false); }
  }
  async function openEditor(period: PeriodWithItems) {
    setEditingPeriod(period); setEditForm(periodToForm(period)); setEditItems([]); setOriginalParticipants([]); setEditParticipantIds([]); setEditGroupIds([]); setEditorLoading(true);
    try {
      const result = await request<{ period: PeriodWithItems; items: EvaluationItem[]; participants: PeriodParticipant[] }>(`/api/admin/periods/${period.id}/items`);
      setEditingPeriod(result.period); setEditForm(periodToForm(result.period)); setEditItems(result.items);
      setOriginalParticipants(result.participants);
      setEditParticipantIds(result.participants.map((person) => person.id)); setEditGroupIds(result.period.personnelGroups?.map((group) => group.id) ?? []);
    } catch (err) { toast(errorMessage(err), 'error'); setEditingPeriod(null); }
    finally { setEditorLoading(false); }
  }
  async function savePeriod(event: FormEvent) {
    event.preventDefault();
    if (saving || editorLoading || personnel.loading || personnel.error) return;
    if (!editingPeriod || (editingPeriod.status === 'draft' && !validItems(editItems))) { toast('请配置 1–10 个评价项，并完整填写名称、短名称和四档锚点', 'error'); return; }
    if (!editParticipantIds.length) { toast('请选择本期参与评价的人员', 'error'); return; }
    if (!editForm.startAt || !editForm.endAt || !Number.isFinite(Date.parse(editForm.startAt)) || !Number.isFinite(Date.parse(editForm.endAt))) { toast('请填写有效的开始和结束时间', 'error'); return; }
    if (Date.parse(editForm.endAt) <= Date.parse(editForm.startAt)) { toast('结束时间必须晚于开始时间', 'error'); return; }
    setSaving(true);
    try {
      const body = { name: editForm.name, year: Number(editForm.year), quarter: Number(editForm.quarter), startAt: new Date(editForm.startAt).toISOString(), endAt: new Date(editForm.endAt).toISOString(), allowSameDepartment: editForm.allowSameDepartment, ...(editingPeriod.status === 'draft' ? { items: editItems } : {}), participantIds: editParticipantIds, personnelGroupIds: editGroupIds };
      const result = await request<{ deletedEvaluationCount: number }>(`/api/admin/periods/${editingPeriod.id}`, { method: 'PUT', body: jsonBody(body) });
      toast(editingPeriod.status === 'draft' ? '草稿基本信息与表单内容已保存' : `周期信息已保存${result.deletedEvaluationCount ? `，已删除 ${result.deletedEvaluationCount} 条不再适用的评价` : ''}`); setEditingPeriod(null); await reloadPeriods();
    } catch (err) { toast(errorMessage(err), 'error'); } finally { setSaving(false); }
  }
  async function executeAction() {
    if (!action) return; setSaving(true);
    try {
      const { period, type } = action;
      const url = type === 'open' || type === 'close' ? `/api/admin/periods/${period.id}/${type}` : `/api/admin/periods/${period.id}/publish-result`;
      const result = await request<{ notifications?: NotificationStats; notificationsEnabled?: boolean }>(url, { method: 'POST', body: type === 'publish' || type === 'unpublish' ? jsonBody({ publish: type === 'publish' }) : undefined });
      if (type === 'open' && result.notificationsEnabled === false) toast('周期已开启；企业微信通知开关已关闭，本次未发送应用消息');
      else if (type === 'open' && result.notifications) {
        const summary = result.notifications; const failed = summary.failed + summary.unbound + summary.disabled;
        toast(`周期已开启，企业微信已通知 ${summary.sent} 人${failed ? `，${failed} 人未送达，可查看通知详情` : summary.pending ? `，${summary.pending} 人等待发送` : ''}`, failed ? 'info' : 'success');
      } else toast(type === 'open' ? '周期已开启' : type === 'close' ? '周期已关闭' : type === 'publish' ? '结果已发布' : '结果已取消发布');
      setAction(null); setPeriodId(period.id); await reloadPeriods();
    } catch (err) { toast(errorMessage(err), 'error'); } finally { setSaving(false); }
  }
  async function removePeriod() {
    if (!deletePeriodTarget) return; setDeletingPeriod(true);
    try {
      await request(`/api/admin/periods/${deletePeriodTarget.id}`, { method: 'DELETE' });
      toast('周期及关联评价数据已删除'); setDeletePeriodTarget(null); await reloadPeriods();
    } catch (err) { toast(errorMessage(err), 'error'); }
    finally { setDeletingPeriod(false); }
  }
  const actionText = action?.type === 'open' ? '开启周期' : action?.type === 'close' ? '关闭周期' : action?.type === 'publish' ? '发布结果' : '取消发布';
  const editorUsers: CadreUser[] = [...personnel.users];
  if (editingPeriod && editingPeriod.status !== 'draft') {
    for (const person of originalParticipants) {
      const index = editorUsers.findIndex((user) => user.id === person.id);
      const user: CadreUser = { ...(index >= 0 ? editorUsers[index] : { isActive: false }), ...person, role: 'evaluator' };
      if (index >= 0) editorUsers[index] = user;
      else editorUsers.push(user);
    }
  }

  return <div><section className="admin-page-title"><div><span className="eyebrow">PERIODS</span><h1>周期管理</h1><p>集中管理评价周期、参与人员、时间安排、表单快照和结果发布；评价项库与评分配置请前往“评价项配置”。</p></div><div className="title-actions"><Button data-testid="new-period-button" disabled={libraryLoading || Boolean(libraryError)} onClick={openCreate}><Plus size={17} />新建周期</Button></div></section>
    {libraryError && <div className="form-error library-load-error"><span>评价项库加载失败：{libraryError}</span><Button size="sm" variant="ghost" onClick={() => void loadLibrary()}>重试</Button></div>}
    <NotificationSettingsPanel onChange={setNotificationSettings} />
    <section className="card table-card periods-table-card"><div className="card-padding-heading"><div><h2>评价周期</h2><p>所有周期均可编辑基本信息和参与人员；评价项及顺序仅草稿可修改。</p></div></div>{periods.length === 0 ? <Empty title="暂无评价周期" /> : <div className="table-scroll"><table className="data-table"><thead><tr><th>周期名称</th><th>评价时间</th><th>参与人员</th><th>状态</th><th>结果发布</th><th>操作</th></tr></thead><tbody>{periods.map((period) => <tr key={period.id}><td><strong>{period.name}</strong><small className="table-subline">{period.year} 年 · 第 {period.quarter} 季度</small></td><td>{formatDate(period.startAt)}<small className="table-subline">至 {formatDate(period.endAt)}</small></td><td><strong>{period.participantCount ?? 0} 人</strong><small className="table-subline">{period.personnelGroups?.map((group) => group.name).join('、') || '本期参与名单'}</small></td><td><StatusBadge status={period.status} /></td><td>{period.resultPublishedAt ? <Badge tone="green">已发布</Badge> : <Badge>未发布</Badge>}</td><td><div className="period-actions">{period.status === 'draft' && <><Button data-testid="draft-edit-items" size="sm" variant="secondary" onClick={() => void openEditor(period)}><FileEdit size={14} />表单设置</Button><Button data-testid="open-period" size="sm" onClick={() => setAction({ period, type: 'open' })}>开启</Button></>}{period.status === 'open' && <Button data-testid="close-period" size="sm" variant="secondary" onClick={() => setAction({ period, type: 'close' })}><Lock size={14} />关闭</Button>}{period.status === 'closed' && (period.resultPublishedAt ? <Button size="sm" variant="secondary" onClick={() => setAction({ period, type: 'unpublish' })}>取消发布</Button> : <Button data-testid="publish-result" size="sm" onClick={() => setAction({ period, type: 'publish' })}><CheckCircle2 size={14} />发布结果</Button>)}{period.status !== 'draft' && <Button size="sm" variant="ghost" onClick={() => setNoticePeriod(period)} data-testid="period-notifications"><BellRing size={14} />通知详情</Button>}<Button data-testid="delete-period" size="sm" variant="ghost" className="danger-ghost" onClick={() => setDeletePeriodTarget(period)}><Trash2 size={14} />删除</Button>{period.status !== 'draft' && <Button data-testid="edit-period" size="sm" variant="secondary" onClick={() => void openEditor(period)}><FileEdit size={14} />编辑</Button>}</div></td></tr>)}</tbody></table></div>}</section>

    <Modal open={createOpen} onClose={() => !saving && setCreateOpen(false)} title="新建评价周期" wide footer={<><Button variant="secondary" onClick={() => setCreateOpen(false)}>取消</Button><Button data-testid="create-period-submit" type="submit" form="period-form" loading={saving}>创建周期</Button></>}><form id="period-form" className="modal-form period-create-form" onSubmit={(e) => void create(e)}><div className="period-basic-fields"><Field label="周期名称" required htmlFor="period-name"><Input id="period-name" aria-label="周期名称" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></Field><div className="form-two"><Field label="年度" required><Input aria-label="年度" type="number" min={2020} max={2100} value={form.year} onChange={(e) => setForm({ ...form, year: e.target.value })} /></Field><Field label="季度"><select className="input" aria-label="季度" value={form.quarter} onChange={(e) => setForm({ ...form, quarter: e.target.value })}>{[1, 2, 3, 4].map((value) => <option key={value} value={value}>第 {value} 季度</option>)}</select></Field></div><div className="form-two"><DateTimePicker id="period-start" label="开始时间" value={form.startAt} onChange={(value) => setForm({ ...form, startAt: value })} required /><DateTimePicker id="period-end" label="结束时间" value={form.endAt} min={form.startAt} onChange={(value) => setForm({ ...form, endAt: value })} required /></div></div><section className="period-personnel-section"><div className="period-personnel-heading"><h3>本期参与人员</h3><label className="checkbox-label period-allow-same-department"><input type="checkbox" checked={form.allowSameDepartment} onChange={(e) => setForm({ ...form, allowSameDepartment: e.target.checked })} />允许相同部门的人员进行评价</label></div><p className="form-note">{form.allowSameDepartment ? '所选成员相互评价；允许相同部门（互评组）人员相互评价，本人仍不能评价本人。本期名单可由管理员在周期管理中编辑。' : '所选成员相互评价；本人及同互评组不互评。本期名单可由管理员在周期管理中编辑。'}</p>{personnel.loading ? <Loading /> : personnel.error ? <ErrorState message={personnel.error} retry={personnel.refresh} /> : <PersonnelPicker users={personnel.users} groups={personnel.groups} selected={participantIds} groupIds={groupIds} onChange={setParticipantIds} onGroupsChange={setGroupIds} />}</section><PeriodItemsEditor library={library} items={periodItems} onChange={setPeriodItems} /></form></Modal>
    <Modal open={editingPeriod !== null} onClose={() => !saving && !editorLoading && setEditingPeriod(null)} title={`${editingPeriod?.status === 'draft' ? '表单设置' : '编辑周期'} · ${editingPeriod?.name || ''}`} wide footer={<><Button variant="secondary" disabled={saving || editorLoading} onClick={() => setEditingPeriod(null)}>取消</Button><Button data-testid="save-period" type="submit" form="draft-items-form" disabled={editorLoading || personnel.loading || Boolean(personnel.error)} loading={saving}>{editingPeriod?.status === 'draft' ? '保存基本信息与表单' : '保存修改'}</Button></>}><form id="draft-items-form" className="modal-form period-create-form" onSubmit={(e) => void savePeriod(e)}>{editorLoading ? <Loading label="正在读取周期及表单快照…" /> : <><div className="period-basic-fields"><p className="form-note">{editingPeriod?.status === 'draft' ? '草稿可修改基本信息、参与人员和表单内容。' : '可修改周期名称、年度、季度、起止时间和参与人员；保存后立即生效。关闭状态和结果发布状态保持不变。'}</p><Field label="周期名称" required htmlFor="draft-period-name"><Input id="draft-period-name" aria-label="周期名称" value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} required /></Field><div className="form-two"><Field label="年度" required><Input aria-label="年度" type="number" min={2020} max={2100} value={editForm.year} onChange={(e) => setEditForm({ ...editForm, year: e.target.value })} required /></Field><Field label="季度"><select className="input" aria-label="季度" value={editForm.quarter} onChange={(e) => setEditForm({ ...editForm, quarter: e.target.value })}>{[1, 2, 3, 4].map((value) => <option key={value} value={value}>第 {value} 季度</option>)}</select></Field></div><div className="form-two"><DateTimePicker id="draft-period-start" label="开始时间" value={editForm.startAt} onChange={(value) => setEditForm({ ...editForm, startAt: value })} required /><DateTimePicker id="draft-period-end" label="结束时间" value={editForm.endAt} min={editForm.startAt} onChange={(value) => setEditForm({ ...editForm, endAt: value })} required /></div></div><section className="period-personnel-section">{editingPeriod?.status !== 'draft' && <p className="picker-warning" role="note">移除人员将永久删除其作为评价人或被评价人的评价及评分；关闭同部门互评将删除已有同组互评记录。以上删除无法恢复，其他评价保留。新增成员可在进行中的周期内填写。</p>}<div className="period-personnel-heading"><h3>本期参与人员</h3><label className="checkbox-label period-allow-same-department"><input type="checkbox" checked={editForm.allowSameDepartment} onChange={(e) => setEditForm({ ...editForm, allowSameDepartment: e.target.checked })} />允许相同部门的人员进行评价</label></div><p className="form-note">{editForm.allowSameDepartment ? '所选成员相互评价；允许相同部门（互评组）人员相互评价，本人仍不能评价本人。本期名单可由管理员在周期管理中编辑。' : '所选成员相互评价；本人及同互评组不互评。本期名单可由管理员在周期管理中编辑。'}</p>{personnel.loading ? <Loading /> : personnel.error ? <ErrorState message={personnel.error} retry={personnel.refresh} /> : <PersonnelPicker users={editorUsers} preserveUnavailable={editingPeriod?.status !== 'draft'} groups={personnel.groups} selected={editParticipantIds} groupIds={editGroupIds} onChange={setEditParticipantIds} onGroupsChange={setEditGroupIds} />}</section>{editingPeriod?.status === 'draft' && <PeriodItemsEditor library={library} items={editItems} onChange={setEditItems} />}</>}</form></Modal>
    <Modal open={action !== null} onClose={() => !saving && setAction(null)} title={`确认${actionText}？`} footer={<><Button variant="secondary" onClick={() => setAction(null)}>取消</Button><Button data-testid="confirm-action" variant={action?.type === 'close' || action?.type === 'unpublish' ? 'danger' : 'primary'} loading={saving} onClick={() => void executeAction()}>确认{actionText}</Button></>}><p>周期：<strong>{action?.period.name}</strong></p><p>{action?.type === 'open' ? `开启后，本期 ${action.period.participantCount ?? 0} 名成员可开始填写。${notificationSettings?.wecomNotificationsEnabled === false ? '企业微信通知开关已关闭，本次不发送应用消息。' : '企业微信通知将按当前通知开关设置发送。'}分值和表单内容会固定；基本信息和参与名单仍可通过编辑调整。` : action?.type === 'close' ? '关闭后所有评价人将不能继续填写或提交，此操作请谨慎执行。' : action?.type === 'publish' ? '发布后，评价人仅能看到本人或本组的匿名平均总分与各评价维度平均分。' : '取消发布后，评价人将无法继续查看本周期结果。'}</p></Modal>
    <Modal open={deletePeriodTarget !== null} onClose={() => !deletingPeriod && setDeletePeriodTarget(null)} title="确认删除周期？" footer={<><Button variant="secondary" disabled={deletingPeriod} onClick={() => setDeletePeriodTarget(null)}>取消</Button><Button data-testid="confirm-delete-period" variant="danger" loading={deletingPeriod} onClick={() => void removePeriod()}><Trash2 size={16} />确认删除</Button></>}><p>周期：<strong>{deletePeriodTarget?.name}</strong></p><p>删除后将同时永久删除该周期下的表单配置、全部评价记录（含已提交评价及评分明细）和催办提醒，且无法恢复。建议确认前先导出或备份需要保留的数据。</p></Modal>
    <PeriodNotifications period={noticePeriod} onClose={() => setNoticePeriod(null)} />
  </div>;
}
