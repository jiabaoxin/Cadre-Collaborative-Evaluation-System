import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { BellRing, CheckCircle2, ChevronDown, ChevronUp, FileEdit, ListPlus, Lock, Plus, Settings2, Trash2 } from 'lucide-react';
import { LEVELS } from '@cadre/shared';
import type { EvaluationItem, LevelKey, Period, PeriodParticipant, NotificationSettings } from '@cadre/shared';
import { errorMessage, formatDate, jsonBody, request } from '../../api';
import { Badge, Button, Empty, ErrorState, Field, Input, Loading, Modal, StatusBadge, Textarea, useToast } from '../../components/ui';
import PersonnelPicker, { usePersonnelOptions } from '../../components/PersonnelPicker';
import PeriodNotifications from './PeriodNotifications';
import type { NotificationStats } from './PeriodNotifications';
import NotificationSettingsPanel from './NotificationSettingsPanel';
import PeriodItemsEditor, { defaultPeriodItems } from './PeriodItemsEditor';
import type { EvaluationItemLibraryEntry } from './PeriodItemsEditor';
import { PeriodSelect, useAdmin } from './AdminShell';

interface PeriodForm { name: string; year: string; quarter: string; startAt: string; endAt: string }
interface PeriodWithItems extends Period { items?: EvaluationItem[] }
interface LibraryForm { id?: number; code: string; title: string; shortTitle: string; prompt: string; sortOrder: string; isActive: boolean; anchors: Record<LevelKey, string> }
const now = new Date();
const blankPeriod: PeriodForm = { name: `${now.getFullYear()}年第一季度`, year: String(now.getFullYear()), quarter: '1', startAt: '', endAt: '' };
const blankAnchors = (): Record<LevelKey, string> => ({ excellent: '主动高效协同，表现显著超出预期', good: '协同表现良好，能够稳定达成要求', average: '基本满足协同要求，仍有改进空间', poor: '协同表现不足，明显影响工作推进' });
const blankLibrary = (): LibraryForm => ({ code: `item_${Date.now()}`, title: '', shortTitle: '', prompt: '', sortOrder: '0', isActive: true, anchors: blankAnchors() });
type Action = { period: Period; type: 'open' | 'close' | 'publish' | 'unpublish' } | null;

function validItems(items: EvaluationItem[]): boolean {
  return items.length >= 1 && items.length <= 10 && items.every((item) => item.title.trim() && item.shortTitle.trim() && LEVELS.every((level) => item.anchors[level.key].trim()));
}
function toDateTimeInput(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
function periodToForm(period: Period): PeriodForm {
  return { name: period.name, year: String(period.year), quarter: String(period.quarter), startAt: toDateTimeInput(period.startAt), endAt: toDateTimeInput(period.endAt) };
}

export default function Periods() {
  const { periods, reloadPeriods, setPeriodId } = useAdmin();
  const [error, setError] = useState(''); const [createOpen, setCreateOpen] = useState(false); const [form, setForm] = useState<PeriodForm>(blankPeriod); const [saving, setSaving] = useState(false);
  const [periodItems, setPeriodItems] = useState<EvaluationItem[]>([]);
  const [scores, setScores] = useState<Record<LevelKey, number>>({ excellent: 3, good: 2, average: 1, poor: 0 }); const [scoresLoading, setScoresLoading] = useState(true);
  const [library, setLibrary] = useState<EvaluationItemLibraryEntry[]>([]); const [libraryLoading, setLibraryLoading] = useState(true); const [libraryError, setLibraryError] = useState(''); const [libraryOpen, setLibraryOpen] = useState(false);
  const [itemModalOpen, setItemModalOpen] = useState(false); const [libraryForm, setLibraryForm] = useState<LibraryForm>(blankLibrary);
  const [draftPeriod, setDraftPeriod] = useState<PeriodWithItems | null>(null); const [draftItems, setDraftItems] = useState<EvaluationItem[]>([]); const [draftForm, setDraftForm] = useState<PeriodForm>(blankPeriod); const [draftLoading, setDraftLoading] = useState(false);
  const [itemCache, setItemCache] = useState<Record<number, EvaluationItem[]>>({});
  const [action, setAction] = useState<Action>(null); const toast = useToast();
  const [deletePeriodTarget, setDeletePeriodTarget] = useState<Period | null>(null); const [deletingPeriod, setDeletingPeriod] = useState(false);
  const [deleteItemTarget, setDeleteItemTarget] = useState<EvaluationItemLibraryEntry | null>(null); const [deletingItem, setDeletingItem] = useState(false);
  const personnel = usePersonnelOptions();
  const [participantIds, setParticipantIds] = useState<number[]>([]);
  const [groupIds, setGroupIds] = useState<number[]>([]);
  const [draftParticipantIds, setDraftParticipantIds] = useState<number[]>([]);
  const [draftGroupIds, setDraftGroupIds] = useState<number[]>([]);
  const [noticePeriod, setNoticePeriod] = useState<Period | null>(null);
  const [notificationSettings, setNotificationSettings] = useState<NotificationSettings | null>(null);

  const loadLibrary = useCallback(async () => {
    setLibraryLoading(true); setLibraryError('');
    try { const result = await request<{ items: EvaluationItemLibraryEntry[] }>('/api/admin/evaluation-items'); setLibrary(result.items); }
    catch (err) { setLibraryError(errorMessage(err)); }
    finally { setLibraryLoading(false); }
  }, []);
  useEffect(() => { void loadLibrary(); }, [loadLibrary]);
  useEffect(() => { request<{ scores: Record<LevelKey, number> }>('/api/admin/settings/scores').then((result) => setScores(result.scores)).catch((err) => setError(errorMessage(err))).finally(() => setScoresLoading(false)); }, []);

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
    setSaving(true);
    try {
      const result = await request<{ period: PeriodWithItems }>('/api/admin/periods', { method: 'POST', body: jsonBody({ name: form.name, year: Number(form.year), quarter: Number(form.quarter), startAt: new Date(form.startAt).toISOString(), endAt: new Date(form.endAt).toISOString(), items: periodItems, participantIds, personnelGroupIds: groupIds }) });
      setItemCache((cache) => ({ ...cache, [result.period.id]: periodItems })); toast('周期及其表单内容已创建'); setCreateOpen(false); await reloadPeriods();
    } catch (err) { toast(errorMessage(err), 'error'); } finally { setSaving(false); }
  }
  async function openDraftEditor(period: PeriodWithItems) {
    setDraftPeriod(period); setDraftForm(periodToForm(period)); setDraftItems([]); setDraftLoading(true);
    try {
      const result = await request<{ period: PeriodWithItems; items: EvaluationItem[]; participants: PeriodParticipant[] }>(`/api/admin/periods/${period.id}/items`);
      setDraftPeriod(result.period); setDraftForm(periodToForm(result.period)); setDraftItems(result.items);
      setDraftParticipantIds(result.participants.map((person) => person.id)); setDraftGroupIds(result.period.personnelGroups?.map((group) => group.id) ?? []);
      setItemCache((cache) => ({ ...cache, [period.id]: result.items }));
    } catch (err) { toast(errorMessage(err), 'error'); setDraftPeriod(null); }
    finally { setDraftLoading(false); }
  }
  async function saveDraftItems(event: FormEvent) {
    event.preventDefault();
    if (!draftPeriod || !validItems(draftItems)) { toast('请配置 1–10 个评价项，并完整填写名称、短名称和四档锚点', 'error'); return; }
    if (!draftParticipantIds.length) { toast('请选择本期参与评价的人员', 'error'); return; }
    if (!draftForm.startAt || !draftForm.endAt || Date.parse(draftForm.endAt) <= Date.parse(draftForm.startAt)) { toast('结束时间必须晚于开始时间', 'error'); return; }
    setSaving(true);
    try {
      const body = { name: draftForm.name, year: Number(draftForm.year), quarter: Number(draftForm.quarter), startAt: new Date(draftForm.startAt).toISOString(), endAt: new Date(draftForm.endAt).toISOString(), items: draftItems, participantIds: draftParticipantIds, personnelGroupIds: draftGroupIds };
      await request(`/api/admin/periods/${draftPeriod.id}`, { method: 'PUT', body: jsonBody(body) });
      setItemCache((cache) => ({ ...cache, [draftPeriod.id]: draftItems })); toast('草稿基本信息与表单内容已保存'); setDraftPeriod(null); await reloadPeriods();
    } catch (err) { toast(errorMessage(err), 'error'); } finally { setSaving(false); }
  }
  function openLibraryItem(item?: EvaluationItemLibraryEntry) {
    setLibraryForm(item ? { id: item.id, code: item.code, title: item.title, shortTitle: item.shortTitle, prompt: item.prompt, sortOrder: String(item.sortOrder), isActive: item.isActive, anchors: { ...item.anchors } } : blankLibrary());
    setItemModalOpen(true);
  }
  async function saveLibraryItem(event: FormEvent) {
    event.preventDefault(); setSaving(true);
    try {
      const body = { ...libraryForm, sortOrder: Number(libraryForm.sortOrder) };
      await request(libraryForm.id ? `/api/admin/evaluation-items/${libraryForm.id}` : '/api/admin/evaluation-items', { method: libraryForm.id ? 'PUT' : 'POST', body: jsonBody(body) });
      toast('评价项已保存；现有周期的表单快照不受影响'); setItemModalOpen(false); await loadLibrary();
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
  async function saveScores(event: FormEvent) {
    event.preventDefault(); setSaving(true);
    try { await request('/api/admin/settings/scores', { method: 'PUT', body: jsonBody({ scores }) }); toast('评分配置已保存，将作用于之后开启的周期'); }
    catch (err) { toast(errorMessage(err), 'error'); } finally { setSaving(false); }
  }
  async function removePeriod() {
    if (!deletePeriodTarget) return; setDeletingPeriod(true);
    try {
      await request(`/api/admin/periods/${deletePeriodTarget.id}`, { method: 'DELETE' });
      toast('周期及关联评价数据已删除'); setDeletePeriodTarget(null); setItemCache({}); await reloadPeriods();
    } catch (err) { toast(errorMessage(err), 'error'); }
    finally { setDeletingPeriod(false); }
  }
  async function removeLibraryItem() {
    if (!deleteItemTarget) return; setDeletingItem(true);
    try {
      await request(`/api/admin/evaluation-items/${deleteItemTarget.id}`, { method: 'DELETE' });
      toast('评价项已删除'); setDeleteItemTarget(null); await loadLibrary();
    } catch (err) { toast(errorMessage(err), 'error'); }
    finally { setDeletingItem(false); }
  }
  const actionText = action?.type === 'open' ? '开启周期' : action?.type === 'close' ? '关闭周期' : action?.type === 'publish' ? '发布结果' : '取消发布';
  const enabledCount = library.filter((item) => item.isActive).length;

  return <div><section className="admin-page-title"><div><span className="eyebrow">PERIODS & SCORES</span><h1>周期与评分</h1><p>集中管理评价项库、周期表单快照、结果发布和评分配置。</p></div><div className="title-actions"><Button data-testid="new-period-button" disabled={libraryLoading} onClick={openCreate}><Plus size={17} />新建周期</Button><PeriodSelect /></div></section>{error && <div className="form-error">{error}</div>}
    <NotificationSettingsPanel onChange={setNotificationSettings} />
    <section className="card table-card periods-table-card"><div className="card-padding-heading"><div><h2>评价周期</h2><p>草稿可调整参与人员和表单；开启后名单、评价项和顺序将锁定。</p></div></div>{periods.length === 0 ? <Empty title="暂无评价周期" /> : <div className="table-scroll"><table className="data-table"><thead><tr><th>周期名称</th><th>评价时间</th><th>参与人员</th><th>状态</th><th>结果发布</th><th>操作</th></tr></thead><tbody>{periods.map((period) => <tr key={period.id}><td><strong>{period.name}</strong><small className="table-subline">{period.year} 年 · 第 {period.quarter} 季度</small></td><td>{formatDate(period.startAt)}<small className="table-subline">至 {formatDate(period.endAt)}</small></td><td><strong>{period.participantCount ?? 0} 人</strong><small className="table-subline">{period.personnelGroups?.map((group) => group.name).join('、') || '本期参与名单'}</small></td><td><StatusBadge status={period.status} /></td><td>{period.resultPublishedAt ? <Badge tone="green">已发布</Badge> : <Badge>未发布</Badge>}</td><td><div className="period-actions">{period.status === 'draft' && <><Button data-testid="draft-edit-items" size="sm" variant="secondary" onClick={() => void openDraftEditor(period)}><FileEdit size={14} />表单设置</Button><Button data-testid="open-period" size="sm" onClick={() => setAction({ period, type: 'open' })}>开启</Button></>}{period.status === 'open' && <Button data-testid="close-period" size="sm" variant="secondary" onClick={() => setAction({ period, type: 'close' })}><Lock size={14} />关闭</Button>}{period.status === 'closed' && (period.resultPublishedAt ? <Button size="sm" variant="secondary" onClick={() => setAction({ period, type: 'unpublish' })}>取消发布</Button> : <Button data-testid="publish-result" size="sm" onClick={() => setAction({ period, type: 'publish' })}><CheckCircle2 size={14} />发布结果</Button>)}{period.status !== 'draft' && <Button size="sm" variant="ghost" onClick={() => setNoticePeriod(period)} data-testid="period-notifications"><BellRing size={14} />通知详情</Button>}<Button data-testid="delete-period" size="sm" variant="ghost" className="danger-ghost" onClick={() => setDeletePeriodTarget(period)}><Trash2 size={14} />删除</Button></div></td></tr>)}</tbody></table></div>}</section>
    <section className="card settings-panel"><div className="item-library-heading"><div><h2><ListPlus size={20} />评价项库</h2><p>维护可复用评价项；新增或修改不会影响既有周期，当前启用 {enabledCount} 项。</p></div><div><Button data-testid="add-item" size="sm" variant="secondary" onClick={() => openLibraryItem()}><Plus size={15} />新增评价项</Button><Button data-testid="manage-items" size="sm" variant="ghost" onClick={() => setLibraryOpen((value) => !value)} aria-expanded={libraryOpen}>{libraryOpen ? '收起' : '管理评价项'}{libraryOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</Button></div></div>{libraryOpen && <div className="item-library-content">{libraryLoading ? <Loading /> : libraryError ? <div className="form-error">{libraryError}<Button size="sm" variant="ghost" onClick={() => void loadLibrary()}>重试</Button></div> : library.length === 0 ? <Empty title="评价项库为空" description="点击新增评价项创建第一个评价维度。" /> : <div className="table-scroll"><table className="data-table"><thead><tr><th>排序</th><th>评价项名称</th><th>状态</th><th>操作</th></tr></thead><tbody>{[...library].sort((a, b) => a.sortOrder - b.sortOrder).map((item) => <tr key={item.id}><td>{item.sortOrder}</td><td><strong>{item.title}</strong><small className="table-subline">{item.prompt}</small></td><td><StatusBadge status={item.isActive ? 'active' : 'inactive'} /></td><td><div className="row-actions"><Button size="sm" variant="ghost" onClick={() => openLibraryItem(item)}><FileEdit size={14} />编辑</Button><Button data-testid="delete-library-item" size="sm" variant="ghost" className="danger-ghost" onClick={() => setDeleteItemTarget(item)}><Trash2 size={14} />删除</Button></div></td></tr>)}</tbody></table></div>}</div>}
      <div className="score-settings"><div className="card-padding-heading"><div><h2><Settings2 size={20} />评分配置</h2><p>修改只作用于之后开启的周期，历史周期保留开启时的分值快照。</p></div></div>{scoresLoading ? <Loading /> : <form onSubmit={(e) => void saveScores(e)}><div className="score-config-grid">{LEVELS.map((level) => <Field key={level.key} label={`${level.label}等级分值`}><div className="score-input"><Input type="number" step="0.5" min={0} value={scores[level.key]} onChange={(e) => setScores({ ...scores, [level.key]: Number(e.target.value) })} required /><span>分</span></div></Field>)}</div><div className="score-example">当前默认表单共 {enabledCount} 项，全部评为“优秀”时总分为 <strong>{scores.excellent * enabledCount}</strong> 分</div><Button type="submit" loading={saving}>保存评分配置</Button></form>}</div>
    </section>

    <Modal open={createOpen} onClose={() => !saving && setCreateOpen(false)} title="新建评价周期" wide footer={<><Button variant="secondary" onClick={() => setCreateOpen(false)}>取消</Button><Button data-testid="create-period-submit" type="submit" form="period-form" loading={saving}>创建周期</Button></>}><form id="period-form" className="modal-form period-create-form" onSubmit={(e) => void create(e)}><div className="period-basic-fields"><Field label="周期名称" required htmlFor="period-name"><Input id="period-name" aria-label="周期名称" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></Field><div className="form-two"><Field label="年度" required><Input aria-label="年度" type="number" min={2020} max={2100} value={form.year} onChange={(e) => setForm({ ...form, year: e.target.value })} /></Field><Field label="季度"><select className="input" aria-label="季度" value={form.quarter} onChange={(e) => setForm({ ...form, quarter: e.target.value })}>{[1, 2, 3, 4].map((value) => <option key={value} value={value}>第 {value} 季度</option>)}</select></Field></div><div className="form-two"><Field label="开始时间" required htmlFor="period-start"><Input id="period-start" aria-label="开始时间" type="datetime-local" value={form.startAt} onChange={(e) => setForm({ ...form, startAt: e.target.value })} required /></Field><Field label="结束时间" required htmlFor="period-end"><Input id="period-end" aria-label="结束时间" type="datetime-local" min={form.startAt} value={form.endAt} onChange={(e) => setForm({ ...form, endAt: e.target.value })} required /></Field></div></div><section className="period-personnel-section"><h3>本期参与人员</h3><p className="form-note">所选成员相互评价；本人及同互评组不互评。周期开启后，本期名单固定。</p>{personnel.loading ? <Loading /> : personnel.error ? <ErrorState message={personnel.error} retry={personnel.refresh} /> : <PersonnelPicker users={personnel.users} groups={personnel.groups} selected={participantIds} groupIds={groupIds} onChange={setParticipantIds} onGroupsChange={setGroupIds} />}</section><PeriodItemsEditor library={library} items={periodItems} onChange={setPeriodItems} /></form></Modal>
    <Modal open={draftPeriod !== null} onClose={() => !saving && setDraftPeriod(null)} title={`表单设置 · ${draftPeriod?.name || ''}`} wide footer={<><Button variant="secondary" onClick={() => setDraftPeriod(null)}>取消</Button><Button type="submit" form="draft-items-form" loading={saving}>保存基本信息与表单</Button></>}><form id="draft-items-form" className="modal-form period-create-form" onSubmit={(e) => void saveDraftItems(e)}>{draftLoading ? <Loading label="正在读取周期及表单快照…" /> : <><div className="period-basic-fields"><p className="form-note">仅草稿周期可修改以下基本信息与表单内容，开启后将全部锁定。</p><Field label="周期名称" required htmlFor="draft-period-name"><Input id="draft-period-name" aria-label="周期名称" value={draftForm.name} onChange={(e) => setDraftForm({ ...draftForm, name: e.target.value })} required /></Field><div className="form-two"><Field label="年度" required><Input aria-label="年度" type="number" min={2020} max={2100} value={draftForm.year} onChange={(e) => setDraftForm({ ...draftForm, year: e.target.value })} required /></Field><Field label="季度"><select className="input" aria-label="季度" value={draftForm.quarter} onChange={(e) => setDraftForm({ ...draftForm, quarter: e.target.value })}>{[1, 2, 3, 4].map((value) => <option key={value} value={value}>第 {value} 季度</option>)}</select></Field></div><div className="form-two"><Field label="开始时间" required htmlFor="draft-period-start"><Input id="draft-period-start" aria-label="开始时间" type="datetime-local" value={draftForm.startAt} onChange={(e) => setDraftForm({ ...draftForm, startAt: e.target.value })} required /></Field><Field label="结束时间" required htmlFor="draft-period-end"><Input id="draft-period-end" aria-label="结束时间" type="datetime-local" min={draftForm.startAt} value={draftForm.endAt} onChange={(e) => setDraftForm({ ...draftForm, endAt: e.target.value })} required /></Field></div></div><section className="period-personnel-section"><h3>本期参与人员</h3>{personnel.loading ? <Loading /> : personnel.error ? <ErrorState message={personnel.error} retry={personnel.refresh} /> : <PersonnelPicker users={personnel.users} groups={personnel.groups} selected={draftParticipantIds} groupIds={draftGroupIds} onChange={setDraftParticipantIds} onGroupsChange={setDraftGroupIds} />}</section><PeriodItemsEditor library={library} items={draftItems} onChange={setDraftItems} /></>}</form></Modal>
    <Modal open={itemModalOpen} onClose={() => !saving && setItemModalOpen(false)} title={libraryForm.id ? '编辑评价项' : '新增评价项'} wide footer={<><Button variant="secondary" onClick={() => setItemModalOpen(false)}>取消</Button><Button data-testid="save-item" type="submit" form="library-item-form" loading={saving}>保存评价项</Button></>}><form id="library-item-form" className="modal-form" onSubmit={(e) => void saveLibraryItem(e)}><Field label="评价项名称" required htmlFor="library-item-title"><Input id="library-item-title" data-testid="item-title-input" value={libraryForm.title} onChange={(e) => setLibraryForm({ ...libraryForm, title: e.target.value })} maxLength={200} required /></Field><div className="form-two"><Field label="图表短名称" required><Input value={libraryForm.shortTitle} onChange={(e) => setLibraryForm({ ...libraryForm, shortTitle: e.target.value })} maxLength={30} required /></Field><Field label="显示排序"><Input type="number" min={0} value={libraryForm.sortOrder} onChange={(e) => setLibraryForm({ ...libraryForm, sortOrder: e.target.value })} /></Field></div><Field label="评价提示语"><Textarea rows={2} value={libraryForm.prompt} onChange={(e) => setLibraryForm({ ...libraryForm, prompt: e.target.value })} placeholder="说明本项关注的协同行为或常见问题" /></Field><div className="anchor-edit-grid">{LEVELS.map((level) => <Field key={level.key} label={`${level.label}档行为锚点描述`} required><Textarea rows={3} value={libraryForm.anchors[level.key]} onChange={(e) => setLibraryForm({ ...libraryForm, anchors: { ...libraryForm.anchors, [level.key]: e.target.value } })} placeholder={`描述“${level.label}”档可观察、可判断的具体行为`} required /></Field>)}</div><label className="checkbox-label"><input type="checkbox" checked={libraryForm.isActive} onChange={(e) => setLibraryForm({ ...libraryForm, isActive: e.target.checked })} />在新建周期中默认启用此评价项</label><p className="form-note">保存只更新评价项库，已有周期继续使用各自保存的表单快照。</p></form></Modal>
    <Modal open={action !== null} onClose={() => !saving && setAction(null)} title={`确认${actionText}？`} footer={<><Button variant="secondary" onClick={() => setAction(null)}>取消</Button><Button data-testid="confirm-action" variant={action?.type === 'close' || action?.type === 'unpublish' ? 'danger' : 'primary'} loading={saving} onClick={() => void executeAction()}>确认{actionText}</Button></>}><p>周期：<strong>{action?.period.name}</strong></p><p>{action?.type === 'open' ? `开启后，本期 ${action.period.participantCount ?? 0} 名成员可开始填写。${notificationSettings?.wecomNotificationsEnabled === false ? '企业微信通知开关已关闭，本次不发送应用消息。' : '企业微信通知将按当前通知开关设置发送。'}参与名单、分值和表单内容会固定，之后不可修改。` : action?.type === 'close' ? '关闭后所有评价人将不能继续填写或提交，此操作请谨慎执行。' : action?.type === 'publish' ? '发布后，评价人仅能看到本人或本组的匿名平均总分与各评价维度平均分。' : '取消发布后，评价人将无法继续查看本周期结果。'}</p></Modal>
    <Modal open={deletePeriodTarget !== null} onClose={() => !deletingPeriod && setDeletePeriodTarget(null)} title="确认删除周期？" footer={<><Button variant="secondary" disabled={deletingPeriod} onClick={() => setDeletePeriodTarget(null)}>取消</Button><Button data-testid="confirm-delete-period" variant="danger" loading={deletingPeriod} onClick={() => void removePeriod()}><Trash2 size={16} />确认删除</Button></>}><p>周期：<strong>{deletePeriodTarget?.name}</strong></p><p>删除后将同时永久删除该周期下的表单配置、全部评价记录（含已提交评价及评分明细）和催办提醒，且无法恢复。建议确认前先导出或备份需要保留的数据。</p></Modal>
    <Modal open={deleteItemTarget !== null} onClose={() => !deletingItem && setDeleteItemTarget(null)} title="确认删除评价项？" footer={<><Button variant="secondary" disabled={deletingItem} onClick={() => setDeleteItemTarget(null)}>取消</Button><Button data-testid="confirm-delete-item" variant="danger" loading={deletingItem} onClick={() => void removeLibraryItem()}><Trash2 size={16} />确认删除</Button></>}><p>确定要删除评价项 <strong>{deleteItemTarget?.title}</strong>（{deleteItemTarget?.code}）吗？</p><p>删除后评价项库中不再提供该项，但不会影响已有周期已保存的表单快照。此操作不可恢复。</p></Modal>
    <PeriodNotifications period={noticePeriod} onClose={() => setNoticePeriod(null)} />
  </div>;
}
