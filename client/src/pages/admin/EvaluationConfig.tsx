import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ChevronDown, ChevronUp, FileEdit, ListPlus, Plus, Settings2, Trash2 } from 'lucide-react';
import { LEVELS } from '@cadre/shared';
import type { LevelKey } from '@cadre/shared';
import { errorMessage, jsonBody, request } from '../../api';
import { Badge, Button, Empty, Field, Input, Loading, Modal, StatusBadge, Textarea, useToast } from '../../components/ui';
import type { EvaluationItemLibraryEntry } from './PeriodItemsEditor';

interface LibraryForm { id?: number; code: string; title: string; shortTitle: string; prompt: string; sortOrder: string; isActive: boolean; anchors: Record<LevelKey, string> }
const blankAnchors = (): Record<LevelKey, string> => ({ excellent: '主动高效协同，表现显著超出预期', good: '协同表现良好，能够稳定达成要求', average: '基本满足协同要求，仍有改进空间', poor: '协同表现不足，明显影响工作推进' });
const blankLibrary = (): LibraryForm => ({ code: `item_${Date.now()}`, title: '', shortTitle: '', prompt: '', sortOrder: '0', isActive: true, anchors: blankAnchors() });

export default function EvaluationConfig() {
  const [library, setLibrary] = useState<EvaluationItemLibraryEntry[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(true);
  const [libraryError, setLibraryError] = useState('');
  const [libraryOpen, setLibraryOpen] = useState(true);
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [libraryForm, setLibraryForm] = useState<LibraryForm>(blankLibrary);
  const [deleteItemTarget, setDeleteItemTarget] = useState<EvaluationItemLibraryEntry | null>(null);
  const [deletingItem, setDeletingItem] = useState(false);
  const [scores, setScores] = useState<Record<LevelKey, number>>({ excellent: 3, good: 2, average: 1, poor: 0 });
  const [scoresLoading, setScoresLoading] = useState(true);
  const [scoresError, setScoresError] = useState('');
  const [saving, setSaving] = useState(false);
  const toast = useToast();

  const loadLibrary = useCallback(async () => {
    setLibraryLoading(true); setLibraryError('');
    try {
      const result = await request<{ items: EvaluationItemLibraryEntry[] }>('/api/admin/evaluation-items');
      setLibrary(result.items || []);
    } catch (err) { setLibraryError(errorMessage(err)); }
    finally { setLibraryLoading(false); }
  }, []);
  const loadScores = useCallback(async () => {
    setScoresLoading(true); setScoresError('');
    try {
      const result = await request<{ scores: Record<LevelKey, number> }>('/api/admin/settings/scores');
      setScores(result.scores);
    } catch (err) { setScoresError(errorMessage(err)); }
    finally { setScoresLoading(false); }
  }, []);

  useEffect(() => { void loadLibrary(); }, [loadLibrary]);
  useEffect(() => { void loadScores(); }, [loadScores]);

  function openLibraryItem(item?: EvaluationItemLibraryEntry) {
    setLibraryForm(item ? {
      id: item.id, code: item.code, title: item.title, shortTitle: item.shortTitle, prompt: item.prompt,
      sortOrder: String(item.sortOrder), isActive: item.isActive, anchors: { ...item.anchors },
    } : blankLibrary());
    setItemModalOpen(true);
  }

  async function saveLibraryItem(event: FormEvent) {
    event.preventDefault(); setSaving(true);
    try {
      const body = { ...libraryForm, sortOrder: Number(libraryForm.sortOrder) };
      await request(libraryForm.id ? `/api/admin/evaluation-items/${libraryForm.id}` : '/api/admin/evaluation-items', {
        method: libraryForm.id ? 'PUT' : 'POST', body: jsonBody(body),
      });
      toast('评价项已保存；现有周期的表单快照不受影响'); setItemModalOpen(false); await loadLibrary();
    } catch (err) { toast(errorMessage(err), 'error'); } finally { setSaving(false); }
  }

  async function saveScores(event: FormEvent) {
    event.preventDefault(); setSaving(true);
    try {
      await request('/api/admin/settings/scores', { method: 'PUT', body: jsonBody({ scores }) });
      toast('评分配置已保存，将作用于之后开启的周期');
    } catch (err) { toast(errorMessage(err), 'error'); } finally { setSaving(false); }
  }

  async function removeLibraryItem() {
    if (!deleteItemTarget) return; setDeletingItem(true);
    try {
      await request(`/api/admin/evaluation-items/${deleteItemTarget.id}`, { method: 'DELETE' });
      toast('评价项已删除'); setDeleteItemTarget(null); await loadLibrary();
    } catch (err) { toast(errorMessage(err), 'error'); } finally { setDeletingItem(false); }
  }

  const enabledCount = library.filter((item) => item.isActive).length;

  return <div>
    <section className="admin-page-title"><div><span className="eyebrow">EVALUATION CONFIG</span><h1>评价项配置</h1><p>维护可复用评价项和评分等级分值；修改只影响之后开启的周期。</p></div></section>
    <section className="card settings-panel">
      <div className="item-library-heading">
        <div><h2><ListPlus size={20} />评价项库</h2><p>维护可复用评价项；新增或修改不会影响既有周期，当前启用 {enabledCount} 项。</p></div>
        <div><Button data-testid="add-item" size="sm" variant="secondary" onClick={() => openLibraryItem()}><Plus size={15} />新增评价项</Button><Button data-testid="manage-items" size="sm" variant="ghost" onClick={() => setLibraryOpen((value) => !value)} aria-expanded={libraryOpen}>{libraryOpen ? '收起' : '管理评价项'}{libraryOpen ? <ChevronUp size={15} /> : <ChevronDown size={15} />}</Button></div>
      </div>
      {libraryOpen && <div className="item-library-content">
        {libraryLoading ? <Loading /> : libraryError ? <div className="form-error">{libraryError}<Button size="sm" variant="ghost" onClick={() => void loadLibrary()}>重试</Button></div> : library.length === 0 ? <Empty title="评价项库为空" description="点击新增评价项创建第一个评价维度。" /> : <div className="table-scroll"><table className="data-table"><thead><tr><th>排序</th><th>评价项名称</th><th>状态</th><th>操作</th></tr></thead><tbody>{[...library].sort((a, b) => a.sortOrder - b.sortOrder).map((item) => <tr key={item.id}><td>{item.sortOrder}</td><td><strong>{item.title}</strong><small className="table-subline">{item.prompt}</small></td><td><StatusBadge status={item.isActive ? 'active' : 'inactive'} /></td><td><div className="row-actions"><Button size="sm" variant="ghost" onClick={() => openLibraryItem(item)}><FileEdit size={14} />编辑</Button><Button data-testid="delete-library-item" size="sm" variant="ghost" className="danger-ghost" onClick={() => setDeleteItemTarget(item)}><Trash2 size={14} />删除</Button></div></td></tr>)}</tbody></table></div>}
      </div>}
      <div className="score-settings">
        <div className="card-padding-heading"><div><h2><Settings2 size={20} />评分配置</h2><p>修改只作用于之后开启的周期，历史周期保留开启时的分值快照。</p></div></div>
        {scoresLoading ? <Loading /> : scoresError ? <div className="form-error">{scoresError}<Button size="sm" variant="ghost" onClick={() => void loadScores()}>重试</Button></div> : <form onSubmit={(e) => void saveScores(e)}>
          <div className="score-config-grid">{LEVELS.map((level) => <Field key={level.key} label={`${level.label}等级分值`}><div className="score-input"><Input type="number" step="0.5" min={0} value={scores[level.key]} onChange={(e) => setScores({ ...scores, [level.key]: Number(e.target.value) })} required /><span>分</span></div></Field>)}</div>
          <div className="score-example">当前默认表单共 {enabledCount} 项，全部评为“优秀”时总分为 <strong>{scores.excellent * enabledCount}</strong> 分</div>
          <Button type="submit" loading={saving}>保存评分配置</Button>
        </form>}
      </div>
    </section>
    <Modal open={itemModalOpen} onClose={() => !saving && setItemModalOpen(false)} title={libraryForm.id ? '编辑评价项' : '新增评价项'} wide footer={<><Button variant="secondary" onClick={() => setItemModalOpen(false)}>取消</Button><Button data-testid="save-item" type="submit" form="library-item-form" loading={saving}>保存评价项</Button></>}>
      <form id="library-item-form" className="modal-form" onSubmit={(e) => void saveLibraryItem(e)}>
        <Field label="评价项名称" required htmlFor="library-item-title"><Input id="library-item-title" data-testid="item-title-input" value={libraryForm.title} onChange={(e) => setLibraryForm({ ...libraryForm, title: e.target.value })} maxLength={200} required /></Field>
        <div className="form-two"><Field label="图表短名称" required><Input value={libraryForm.shortTitle} onChange={(e) => setLibraryForm({ ...libraryForm, shortTitle: e.target.value })} maxLength={30} required /></Field><Field label="显示排序"><Input type="number" min={0} value={libraryForm.sortOrder} onChange={(e) => setLibraryForm({ ...libraryForm, sortOrder: e.target.value })} /></Field></div>
        <Field label="评价提示语"><Textarea rows={2} value={libraryForm.prompt} onChange={(e) => setLibraryForm({ ...libraryForm, prompt: e.target.value })} placeholder="说明本项关注的协同行为或常见问题" /></Field>
        <div className="anchor-edit-grid">{LEVELS.map((level) => <Field key={level.key} label={`${level.label}档行为锚点描述`} required><Textarea rows={3} value={libraryForm.anchors[level.key]} onChange={(e) => setLibraryForm({ ...libraryForm, anchors: { ...libraryForm.anchors, [level.key]: e.target.value } })} placeholder={`描述“${level.label}”档可观察、可判断的具体行为`} required /></Field>)}</div>
        <label className="checkbox-label"><input type="checkbox" checked={libraryForm.isActive} onChange={(e) => setLibraryForm({ ...libraryForm, isActive: e.target.checked })} />在新建周期中默认启用此评价项</label>
        <p className="form-note">保存只更新评价项库，已有周期继续使用各自保存的表单快照。</p>
      </form>
    </Modal>
    <Modal open={deleteItemTarget !== null} onClose={() => !deletingItem && setDeleteItemTarget(null)} title="确认删除评价项？" footer={<><Button variant="secondary" disabled={deletingItem} onClick={() => setDeleteItemTarget(null)}>取消</Button><Button data-testid="confirm-delete-item" variant="danger" loading={deletingItem} onClick={() => void removeLibraryItem()}><Trash2 size={16} />确认删除</Button></>}>
      <p>确定要删除评价项 <strong>{deleteItemTarget?.title}</strong>（{deleteItemTarget?.code}）吗？</p>
      <p>删除后评价项库中不再提供该项，但不会影响已有周期已保存的表单快照。此操作不可恢复。</p>
    </Modal>
  </div>;
}
