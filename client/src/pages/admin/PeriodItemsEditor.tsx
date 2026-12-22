import { useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import { LEVELS } from '@cadre/shared';
import type { EvaluationItem, LevelKey } from '@cadre/shared';
import { Badge, Button, Field, Input, Textarea } from '../../components/ui';

export interface EvaluationItemLibraryEntry extends EvaluationItem { isActive: boolean }

function snapshot(item: EvaluationItem, sortOrder = item.sortOrder): EvaluationItem {
  return { id: item.id, code: item.code, title: item.title, shortTitle: item.shortTitle, prompt: item.prompt, sortOrder, anchors: { ...item.anchors } };
}
function ordered(items: EvaluationItem[]): EvaluationItem[] {
  return items.map((item, index) => ({ ...item, sortOrder: index + 1 }));
}
export function defaultPeriodItems(library: EvaluationItemLibraryEntry[]): EvaluationItem[] {
  return ordered(library.filter((item) => item.isActive).sort((a, b) => a.sortOrder - b.sortOrder).map((item) => snapshot(item)));
}

export default function PeriodItemsEditor({ library, items, onChange }: {
  library: EvaluationItemLibraryEntry[]; items: EvaluationItem[]; onChange: (items: EvaluationItem[]) => void;
}) {
  const [expanded, setExpanded] = useState<string | null>(items[0]?.code ?? null);
  const selectedCodes = new Set(items.map((item) => item.code));
  const unselected = library.filter((item) => !selectedCodes.has(item.code)).sort((a, b) => a.sortOrder - b.sortOrder);

  function update(code: string, patch: Partial<EvaluationItem>) {
    onChange(items.map((item) => item.code === code ? { ...item, ...patch } : item));
  }
  function updateAnchor(code: string, level: LevelKey, value: string) {
    onChange(items.map((item) => item.code === code ? { ...item, anchors: { ...item.anchors, [level]: value } } : item));
  }
  function toggleLibrary(item: EvaluationItemLibraryEntry, enabled: boolean) {
    if (enabled && items.length < 10) onChange(ordered([...items, snapshot(item, items.length + 1)]));
    if (!enabled) onChange(ordered(items.filter((selected) => selected.code !== item.code)));
  }
  function move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= items.length) return;
    const next = [...items]; [next[index], next[target]] = [next[target], next[index]]; onChange(ordered(next));
  }
  function remove(code: string) {
    onChange(ordered(items.filter((item) => item.code !== code)));
    if (expanded === code) setExpanded(null);
  }
  function addCustom() {
    if (items.length >= 10) return;
    const stamp = Date.now();
    const code = `custom_${stamp}`;
    const item: EvaluationItem = {
      id: stamp, code, title: `自定义评价项 ${items.length + 1}`, shortTitle: '自定义维度', prompt: '请根据实际协作表现选择最符合的一档', sortOrder: items.length + 1,
      anchors: { excellent: '主动高效协同，表现显著超出预期', good: '协同表现良好，能够稳定达成要求', average: '基本满足协同要求，仍有改进空间', poor: '协同表现不足，明显影响工作推进' },
    };
    onChange([...items, item]); setExpanded(code);
  }

  return <div className="period-items-editor" data-testid="period-items-editor">
    <div className="items-editor-heading"><div><h3>表单内容</h3><p>勾选本周期使用的评价项，展开后可编辑本周期快照。</p></div><Badge tone="blue">已选 {items.length} / 10 项</Badge></div>
    <div className="items-editor-note">这里的修改仅作用于当前周期，不会修改评价项库；周期开启后表单内容将锁定。</div>
    <div className="period-item-list">{items.map((item, index) => <article className={`period-item-row ${expanded === item.code ? 'expanded' : ''}`} key={item.code}>
      <div className="period-item-summary"><input type="checkbox" checked data-testid={`period-item-checkbox-${item.code}`} aria-label={`启用${item.title}`} onChange={(event) => { if (!event.target.checked) remove(item.code); }} /><button type="button" className="item-expand-button" onClick={() => setExpanded(expanded === item.code ? null : item.code)} aria-expanded={expanded === item.code}><span><strong>{item.title || '未命名评价项'}</strong><small>{item.code}</small></span>{expanded === item.code ? <ChevronUp size={17} /> : <ChevronDown size={17} />}</button><div className="item-order-actions"><button type="button" className="icon-btn" disabled={index === 0} onClick={() => move(index, -1)} aria-label={`上移${item.title}`} title="上移"><ArrowUp size={15} /></button><button type="button" className="icon-btn" disabled={index === items.length - 1} onClick={() => move(index, 1)} aria-label={`下移${item.title}`} title="下移"><ArrowDown size={15} /></button><button type="button" className="icon-btn danger-icon" onClick={() => remove(item.code)} aria-label={`移除${item.title}`} title="移除"><Trash2 size={15} /></button></div></div>
      {expanded === item.code && <div className="period-item-fields"><div className="form-two"><Field label="评价项名称" required><Input value={item.title} onChange={(event) => update(item.code, { title: event.target.value })} maxLength={200} required /></Field><Field label="图表短名称" required><Input value={item.shortTitle} onChange={(event) => update(item.code, { shortTitle: event.target.value })} maxLength={30} required /></Field></div><Field label="评价提示语"><Textarea rows={2} value={item.prompt} onChange={(event) => update(item.code, { prompt: event.target.value })} placeholder="说明本项关注的协同行为或常见问题" /></Field><div className="anchor-edit-grid">{LEVELS.map((level) => <Field key={level.key} label={`${level.label}档行为锚点描述`} required><Textarea rows={3} value={item.anchors[level.key]} onChange={(event) => updateAnchor(item.code, level.key, event.target.value)} placeholder={`描述“${level.label}”档可观察、可判断的具体行为`} required /></Field>)}</div></div>}
    </article>)}</div>
    {unselected.length > 0 && <div className="available-items"><h4>从评价项库添加</h4>{unselected.map((item) => <label className={!item.isActive ? 'inactive' : ''} key={item.code}><input type="checkbox" checked={false} disabled={!item.isActive || items.length >= 10} data-testid={`period-item-checkbox-${item.code}`} onChange={(event) => toggleLibrary(item, event.target.checked)} /><span><strong>{item.title}</strong><small>{item.code}</small></span>{!item.isActive && <Badge>已停用</Badge>}</label>)}</div>}
    {items.length === 0 && <p className="items-validation" role="alert">请至少启用或添加 1 个评价项。</p>}
    <Button type="button" data-testid="add-period-custom-item" variant="secondary" disabled={items.length >= 10} onClick={addCustom}><Plus size={16} />添加自定义评价项</Button>
  </div>;
}
