import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TextareaHTMLAttributes } from 'react';
import { BookOpen, CheckCircle2, ChevronDown, ChevronUp, Clock3, MessageSquareText, Save, Search, Send } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import { LEVELS, formatScore, meaningfulLength } from '@cadre/shared';
import type { LevelKey, WorksheetData, WorksheetRow, WorksheetSubmitResponse } from '@cadre/shared';
import { errorMessage, jsonBody, queryString, request } from '../api';
import PeriodSwitcher, { defaultTaskPeriod, useAvailablePeriods } from '../components/PeriodSwitcher';
import { Button, Empty, ErrorState, Input, Loading, Modal, StatusBadge, useToast } from '../components/ui';

function serializeRow(row: WorksheetRow): string {
  return JSON.stringify({
    scores: row.scores.map((score) => [score.itemCode, score.level, score.comment.trim()]),
    positive: row.positive.trim(),
    improvement: row.improvement.trim(),
    suggestion: row.suggestion.trim(),
  });
}

function rowPayload(row: WorksheetRow) {
  return {
    targetUserId: row.targetUserId,
    scores: row.scores.map(({ itemCode, level, comment }) => ({ itemCode, level, comment })),
    positive: row.positive,
    improvement: row.improvement,
    suggestion: row.suggestion,
  };
}

function levelLabel(level: LevelKey | null): string {
  return LEVELS.find((item) => item.key === level)?.label ?? '';
}

function GrowingTextarea({ value, className = '', ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(Math.max(element.scrollHeight + 2, 36), 132)}px`;
  }, [value]);
  return <textarea ref={ref} rows={1} value={value} className={`input worksheet-comment ${className}`} {...props} />;
}

interface SkippedRow { name: string; reason: string }
interface SubmitDialogState { ids: number[]; skipped: SkippedRow[] }

export default function EvaluatorHome() {
  const { periods, loading: periodsLoading, error: periodsError, reload: reloadPeriods } = useAvailablePeriods();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedId = Number(searchParams.get('periodId')) || null;
  const selectedPeriodId = requestedId && periods.some((period) => period.id === requestedId) ? requestedId : null;

  const [data, setData] = useState<WorksheetData | null>(null);
  const [savedRows, setSavedRows] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveTick, setSaveTick] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [submitDialog, setSubmitDialog] = useState<SubmitDialogState | null>(null);
  const [criteriaOpen, setCriteriaOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState('');
  const [company, setCompany] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const dataRef = useRef<WorksheetData | null>(null);
  const rowsRef = useRef<WorksheetRow[]>([]);
  const savedRef = useRef<Record<number, string>>({});
  const savingRef = useRef(false);
  const toast = useToast();

  useEffect(() => {
    if (periodsLoading || selectedPeriodId || periods.length === 0) return;
    const fallback = defaultTaskPeriod(periods);
    if (fallback) setSearchParams({ periodId: String(fallback.id) }, { replace: true });
  }, [periods, periodsLoading, selectedPeriodId, setSearchParams]);

  useEffect(() => {
    let active = true;
    if (!selectedPeriodId) { setData(null); dataRef.current = null; rowsRef.current = []; setLoading(false); return; }
    setLoading(true); setLoadError(''); setSaveState('idle'); setSubmitDialog(null); setExpanded(new Set());
    setSearch(''); setCompany(''); setStatusFilter('');
    request<WorksheetData>(`/api/evaluations/worksheet${queryString({ periodId: selectedPeriodId })}`)
      .then((result) => {
        if (!active) return;
        dataRef.current = result; rowsRef.current = result.rows;
        const saved = Object.fromEntries(result.rows.map((row) => [row.targetUserId, serializeRow(row)]));
        savedRef.current = saved; setSavedRows(saved);
        setData(result);
      })
      .catch((error) => { if (active) { setData(null); dataRef.current = null; rowsRef.current = []; setLoadError(errorMessage(error)); } })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [selectedPeriodId, reloadKey]);

  const period = data?.period ?? null;
  const items = data?.items ?? [];
  const rows = data?.rows ?? [];
  const dirtyCount = useMemo(() => rows.filter((row) => row.status !== 'submitted' && serializeRow(row) !== savedRows[row.targetUserId]).length, [rows, savedRows]);

  const mergeServerRows = useCallback((serverRows: WorksheetRow[], snapshots: Map<number, string>) => {
    const byId = new Map(serverRows.map((row) => [row.targetUserId, row]));
    setData((current) => {
      if (!current) return current;
      const nextRows = current.rows.map((row) => {
        const updated = byId.get(row.targetUserId);
        if (!updated) return row;
        if (updated.status === 'submitted' || serializeRow(row) === snapshots.get(row.targetUserId)) return updated;
        return {
          ...row, evaluationId: updated.evaluationId, status: updated.status, totalScore: updated.totalScore,
          updatedAt: updated.updatedAt, returnReason: updated.returnReason, submittedAt: updated.submittedAt,
        };
      });
      rowsRef.current = nextRows;
      return { ...current, rows: nextRows };
    });
    const nextSaved = { ...savedRef.current };
    for (const row of serverRows) nextSaved[row.targetUserId] = serializeRow(row);
    savedRef.current = nextSaved;
    setSavedRows(nextSaved);
  }, []);

  const saveDirty = useCallback(async (automatic = false): Promise<boolean> => {
    const current = dataRef.current;
    if (!current || current.period.status !== 'open') return false;
    if (savingRef.current) return false;
    const pending = rowsRef.current.filter((row) => row.status !== 'submitted' && serializeRow(row) !== savedRef.current[row.targetUserId]);
    if (pending.length === 0) { if (!automatic) toast('当前没有需要保存的修改', 'info'); return true; }
    savingRef.current = true; setSaveState('saving');
    const snapshots = new Map(pending.map((row) => [row.targetUserId, serializeRow(row)]));
    try {
      const result = await request<WorksheetData>('/api/evaluations/worksheet', {
        method: 'PUT', body: jsonBody({ periodId: current.period.id, rows: pending.map(rowPayload) }),
      });
      mergeServerRows(result.rows, snapshots);
      setSaveState('saved');
      if (!automatic) toast('草稿已保存');
      return true;
    } catch (error) {
      setSaveState('error');
      if (!automatic) toast(errorMessage(error), 'error');
      return false;
    } finally {
      savingRef.current = false;
      setSaveTick((value) => value + 1);
    }
  }, [mergeServerRows, toast]);
  const saveDirtyRef = useRef(saveDirty);
  saveDirtyRef.current = saveDirty;

  useEffect(() => {
    if (period?.status !== 'open' || dirtyCount === 0 || submitting) return;
    const timer = window.setTimeout(() => { void saveDirtyRef.current(true); }, 800);
    return () => window.clearTimeout(timer);
  }, [rows, savedRows, saveTick, period?.status, dirtyCount, submitting]);

  useEffect(() => {
    const handler = (event: BeforeUnloadEvent) => {
      if (dirtyCount > 0 && period?.status === 'open') { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirtyCount, period?.status]);

  function updateRows(updater: (current: WorksheetRow[]) => WorksheetRow[]) {
    setData((current) => {
      if (!current) return current;
      const nextRows = updater(current.rows);
      rowsRef.current = nextRows;
      return { ...current, rows: nextRows };
    });
    setSaveState('idle');
  }
  function updateLevel(targetUserId: number, itemCode: string, level: LevelKey | null) {
    updateRows((current) => current.map((row) => row.targetUserId === targetUserId
      ? { ...row, scores: row.scores.map((score) => score.itemCode === itemCode ? { ...score, level } : score) } : row));
  }
  function updateComment(targetUserId: number, itemCode: string, comment: string) {
    updateRows((current) => current.map((row) => row.targetUserId === targetUserId
      ? { ...row, scores: row.scores.map((score) => score.itemCode === itemCode ? { ...score, comment } : score) } : row));
  }
  function updateOverall(targetUserId: number, field: 'positive' | 'improvement' | 'suggestion', value: string) {
    updateRows((current) => current.map((row) => row.targetUserId === targetUserId ? { ...row, [field]: value } : row));
  }
  function toggleExpanded(targetUserId: number) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(targetUserId)) next.delete(targetUserId); else next.add(targetUserId);
      return next;
    });
  }
  function rowIssue(row: WorksheetRow): string | null {
    const missing = row.scores.filter((score) => !score.level).length;
    if (missing) return `还有 ${missing} 项未选择评分`;
    for (const score of row.scores) {
      if (score.level !== 'excellent' && score.level !== 'poor') continue;
      const length = meaningfulLength(score.comment);
      if (length < 10) {
        const title = items.find((item) => item.code === score.itemCode)?.shortTitle || '评分项';
        return `${title}选择${levelLabel(score.level)}，说明还需 ${10 - length} 字`;
      }
    }
    return null;
  }
  function requestSubmitAll() {
    const ids: number[] = []; const skipped: SkippedRow[] = [];
    for (const row of rowsRef.current) {
      if (row.status === 'submitted') continue;
      const problem = rowIssue(row);
      if (problem) skipped.push({ name: row.person.name, reason: problem }); else ids.push(row.targetUserId);
    }
    if (ids.length === 0 && skipped.length === 0) { toast('全部人员均已提交，无需重复提交', 'info'); return; }
    setSubmitDialog({ ids, skipped });
  }
  async function executeSubmit() {
    const current = dataRef.current;
    const dialog = submitDialog;
    if (!current || !dialog || dialog.ids.length === 0) return;
    setSubmitting(true);
    try {
      const targets = new Set(dialog.ids);
      const targetRows = rowsRef.current.filter((row) => targets.has(row.targetUserId));
      const snapshots = new Map(targetRows.map((row) => [row.targetUserId, serializeRow(row)]));
      const result = await request<WorksheetSubmitResponse>('/api/evaluations/worksheet/submit', {
        method: 'POST',
        body: jsonBody({ periodId: current.period.id, rows: targetRows.map(rowPayload), targetUserIds: dialog.ids }),
      });
      mergeServerRows(result.rows, snapshots);
      const okCount = result.results.filter((entry) => entry.ok).length;
      const failures = result.results.filter((entry) => !entry.ok);
      if (failures.length > 0) {
        const names = new Map(rowsRef.current.map((row) => [row.targetUserId, row.person.name]));
        const detail = failures.slice(0, 3).map((entry) => `${names.get(entry.targetUserId) || '未知人员'}：${entry.error || '提交失败'}`).join('；');
        toast(`${okCount > 0 ? `已提交 ${okCount} 人；` : ''}${failures.length} 人提交失败 —— ${detail}${failures.length > 3 ? ' 等' : ''}`, 'error');
      } else {
        toast(okCount > 1 ? `已提交 ${okCount} 人的评价` : '评价已提交，感谢您的反馈');
      }
      setSubmitDialog(null);
    } catch (error) {
      toast(errorMessage(error), 'error');
    } finally {
      setSubmitting(false);
    }
  }
  async function changePeriod(nextPeriodId: number) {
    if (nextPeriodId === selectedPeriodId) return;
    if (dirtyCount > 0) {
      const saved = await saveDirtyRef.current(true);
      if (!saved) { toast('当前周期还有未保存的内容，保存失败，暂未切换周期', 'error'); return; }
    }
    setSearchParams({ periodId: String(nextPeriodId) });
  }

  const companies = useMemo(() => Array.from(new Set(rows.map((row) => row.person.company))), [rows]);
  const filteredRows = useMemo(() => rows.filter((row) => {
    if (company && row.person.company !== company) return false;
    if (statusFilter === 'pending') { if (row.status === 'submitted') return false; }
    else if (statusFilter && row.status !== statusFilter) return false;
    if (search.trim()) {
      const haystack = `${row.person.name}${row.person.position}${row.person.departmentPath}${row.group.fullPath}`.toLowerCase();
      if (!haystack.includes(search.trim().toLowerCase())) return false;
    }
    return true;
  }), [rows, search, company, statusFilter]);

  const total = rows.length;
  const submittedCount = rows.filter((row) => row.status === 'submitted').length;
  const draftCount = rows.filter((row) => row.status === 'draft').length;
  const percent = total ? Math.round(submittedCount / total * 100) : 0;
  const open = period?.status === 'open';
  const editable = open && !submitting;
  const maxTotal = period ? period.scores.excellent * items.length : 0;
  const columnCount = 2 + items.length * 2;
  const submitNames = submitDialog ? submitDialog.ids.map((id) => rows.find((row) => row.targetUserId === id)?.person.name).filter(Boolean) as string[] : [];
  const saveStateText = saveState === 'saving' ? '正在保存…'
    : saveState === 'error' ? '自动保存失败，请点击“保存草稿”重试'
    : dirtyCount > 0 ? '修改待保存…'
    : saveState === 'saved' ? '草稿已自动保存'
    : '修改后将自动保存';

  return <>
    <div className="evaluator-home worksheet-page">
      <section className="welcome-row">
        <div><h1>协同互评</h1></div>
        <div className="home-period-toolbar home-heading-toolbar">
          <PeriodSwitcher periods={periods} value={selectedPeriodId} disabled={periodsLoading} onChange={(nextPeriodId) => void changePeriod(nextPeriodId)} />
          {selectedPeriodId && period && <StatusBadge status={period.status} />}
        </div>
      </section>
      {periodsLoading ? <div className="card"><Loading label="正在加载评价周期…" /></div>
        : periodsError ? <ErrorState message={periodsError} retry={reloadPeriods} />
        : periods.length === 0 ? <Empty title="暂无可用评价周期" description="开放或已关闭的周期会显示在这里。" />
        : !selectedPeriodId ? <div className="card"><Loading label="正在选择最近有效周期…" /></div>
        : loading ? <div className="card"><Loading label="正在加载评价表…" /></div>
        : loadError ? <ErrorState message={loadError} retry={() => setReloadKey((value) => value + 1)} />
        : !data || !period ? <Empty title="当前周期暂无评价任务" description="请切换其他周期，或联系管理员确认人员配置。" />
        : <>
          {period.status === 'closed' && <div className="history-notice worksheet-history-notice">本周期已关闭，以下评价内容仅可回看，不能修改或继续提交。</div>}
          <section className="progress-card worksheet-progress">
            <div className="progress-copy">
              <span className="progress-icon"><CheckCircle2 size={22} /></span>
              <div><p>{period.name} · 完成进度</p><div className="progress-number">已提交 <strong>{submittedCount}</strong><span> / {total} 人</span></div></div>
              <div className="progress-side">
                <span className="progress-stats" data-testid="worksheet-stats">{submittedCount === total ? '全部人员已提交' : `未开始 ${rows.length - submittedCount - draftCount} 人 · 草稿 ${draftCount} 人 · 待提交 ${total - submittedCount} 人`}</span>
                <div className="progress-percent">{percent}<small>%</small></div>
              </div>
            </div>
            <div className="progress-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={`已提交${submittedCount}人，共${total}人`}><span style={{ width: `${percent}%` }} /></div>
            <div className="progress-foot">
              <span>{open ? '整表填写，修改后自动保存草稿' : '历史周期只读回看'}</span>
            </div>
          </section>

          <section className="card worksheet-card">
            <div className="worksheet-toolbar">
              <div className="worksheet-filters">
                <div className="search-box"><Search size={16} /><Input aria-label="搜索被评人" placeholder="搜索姓名 / 岗位 / 部门" value={search} onChange={(event) => setSearch(event.target.value)} /></div>
                <select className="input select" aria-label="按公司筛选" value={company} onChange={(event) => setCompany(event.target.value)}><option value="">全部公司</option>{companies.map((name) => <option key={name} value={name}>{name}</option>)}</select>
                <select className="input select" aria-label="按评价状态筛选" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                  <option value="">全部状态</option><option value="pending">未完成</option><option value="not_started">未开始</option><option value="draft">草稿</option><option value="submitted">已提交</option>
                </select>
                {(search || company || statusFilter) && <button type="button" className="worksheet-clear" onClick={() => { setSearch(''); setCompany(''); setStatusFilter(''); }}>清除筛选</button>}
                <span className="worksheet-count" data-testid="worksheet-count">显示 {filteredRows.length} / {total} 人</span>
              </div>
              <div className="worksheet-actions">
                <button type="button" className="worksheet-criteria-btn" onClick={() => setCriteriaOpen(true)}><BookOpen size={15} />评分标准</button>
                {open && <>
                  <span className={`worksheet-save-state${saveState === 'error' ? ' is-error' : dirtyCount > 0 ? ' is-pending' : ''}`} data-testid="worksheet-save-state">
                    {saveState === 'saving' ? <Clock3 size={14} className="spin" /> : saveState === 'saved' && dirtyCount === 0 ? <CheckCircle2 size={14} /> : null}{saveStateText}
                  </span>
                  <Button size="sm" variant="secondary" data-testid="save-worksheet" loading={saveState === 'saving'} onClick={() => void saveDirtyRef.current(false)}><Save size={15} />保存草稿</Button>
                  <Button size="sm" data-testid="submit-all" disabled={submitting} onClick={requestSubmitAll}><Send size={15} />提交全部已完成</Button>
                </>}
              </div>
            </div>
            <div className="worksheet-scroll">
              <table className="worksheet-table" data-testid="worksheet-table">
                <colgroup>
                  <col className="worksheet-col-person" />
                  {items.map((item) => <Fragment key={item.code}><col className="worksheet-col-score" /><col className="worksheet-col-comment" /></Fragment>)}
                  <col className="worksheet-col-total" />
                </colgroup>
                <thead>
                  <tr>
                    <th className="worksheet-person-head">姓名 / 评分项</th>
                    {items.map((item) => <Fragment key={item.code}>
                      <th className="worksheet-score-head" title={`${item.title}\n${LEVELS.map((level) => `${level.label}：${item.anchors[level.key]}`).join('\n')}`}>
                        <strong>{item.title}</strong>
                      </th>
                      <th className="worksheet-comment-head">具体事项说明</th>
                    </Fragment>)}
                    <th className="worksheet-total-head">总分<small>满分 {maxTotal}</small></th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.length === 0 ? <tr><td colSpan={columnCount} className="worksheet-empty-cell"><Empty title="没有匹配的人员" description="请调整姓名、公司或状态筛选条件。" /></td></tr>
                    : filteredRows.map((row) => {
                      const rowEditable = editable && row.status !== 'submitted';
                      const currentTotal = row.scores.reduce((sum, score) => sum + (score.level && period ? period.scores[score.level] : 0), 0);
                      const isExpanded = expanded.has(row.targetUserId);
                      return <Fragment key={row.targetUserId}>
                        <tr className={`worksheet-row status-${row.status}${row.returnReason ? ' has-return' : ''}`} data-testid={`worksheet-row-${row.targetUserId}`}>
                          <td className="worksheet-person-cell">
                            <div className="worksheet-person-top"><strong>{row.person.name}</strong>{row.status !== 'not_started' && <StatusBadge status={row.status} />}</div>
                            {row.returnReason && <div className="worksheet-return" title={`管理员退回原因：${row.returnReason}`}>已退回：{row.returnReason}</div>}
                            <div className="worksheet-person-foot">
                              <div className="worksheet-person-buttons">
                                <button type="button" className={`worksheet-overall-toggle${isExpanded ? ' is-open' : ''}`} aria-expanded={isExpanded} data-testid={`overall-toggle-${row.targetUserId}`} onClick={() => toggleExpanded(row.targetUserId)}>
                                  <MessageSquareText size={13} />综合评价{isExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                </button>
                              </div>
                            </div>
                          </td>
                          {items.map((item) => {
                            const input = row.scores.find((score) => score.itemCode === item.code);
                            const level = input?.level ?? null;
                            const comment = input?.comment ?? '';
                            const commentRequired = level === 'excellent' || level === 'poor';
                            const length = meaningfulLength(comment);
                            const commentInvalid = commentRequired && length < 10;
                            const anchorTitle = level ? `${levelLabel(level)}标准：${item.anchors[level]}` : '请选择评分等级';
                            return <Fragment key={item.code}>
                              <td className={`worksheet-score-cell${level ? ` has-${level}` : ''}`}>
                                <select
                                  className={`input select worksheet-select${level ? ` is-${level}` : ''}${commentInvalid ? ' needs-comment' : ''}`}
                                  aria-label={`${row.person.name} · ${item.shortTitle} 评分`}
                                  data-testid={`score-select-${row.targetUserId}-${item.code}`}
                                  title={anchorTitle} value={level ?? ''} disabled={!rowEditable}
                                  onChange={(event) => updateLevel(row.targetUserId, item.code, (event.target.value || null) as LevelKey | null)}
                                >
                                  <option value="">请选择</option>
                                  {LEVELS.map((option) => <option key={option.key} value={option.key}>{option.label} {period.scores[option.key]}分</option>)}
                                </select>
                              </td>
                              <td className={`worksheet-comment-cell${commentInvalid ? ' is-invalid' : ''}`}>
                                <GrowingTextarea
                                  value={comment} disabled={!rowEditable}
                                  className={commentInvalid ? 'is-invalid' : ''}
                                  aria-label={`${row.person.name} · ${item.shortTitle} 具体事项说明`}
                                  data-testid={`score-comment-${row.targetUserId}-${item.code}`}
                                  placeholder={commentRequired ? '必填：具体依据（不少于10字）' : '选填：具体协作事实'}
                                  onChange={(event) => updateComment(row.targetUserId, item.code, event.target.value)}
                                />
                                {commentRequired && <small className={`worksheet-comment-hint${commentInvalid ? ' is-invalid' : ''}`}>{commentInvalid ? `${length}/10 字，还需 ${10 - length} 字` : `${length}/10 字 · 已满足`}</small>}
                              </td>
                            </Fragment>;
                          })}
                          <td className="worksheet-total-cell" data-testid={`row-total-${row.targetUserId}`} title={row.status === 'submitted' ? '已提交总分' : '当前填写得分'}>
                            <strong>{formatScore(row.status === 'submitted' ? row.totalScore ?? 0 : currentTotal)}</strong><small>/{maxTotal}</small>
                          </td>
                        </tr>
                        {isExpanded && <tr className="worksheet-overall-row">
                          <td colSpan={columnCount}>
                            <div className="worksheet-overall-panel">
                              <span className="worksheet-overall-title">综合评价（选填） · {row.person.name}</span>
                              <div className="worksheet-overall-grid">
                                <label><span>值得肯定的协同表现</span><textarea className="input" rows={2} disabled={!rowEditable} value={row.positive} placeholder="哪些协同表现给您留下了深刻印象？" data-testid={`overall-positive-${row.targetUserId}`} onChange={(event) => updateOverall(row.targetUserId, 'positive', event.target.value)} /></label>
                                <label><span>需要改进的问题</span><textarea className="input" rows={2} disabled={!rowEditable} value={row.improvement} placeholder="哪些具体问题影响了协作效率或结果？" data-testid={`overall-improvement-${row.targetUserId}`} onChange={(event) => updateOverall(row.targetUserId, 'improvement', event.target.value)} /></label>
                                <label><span>建议（含是否需要公司协调）</span><textarea className="input" rows={2} disabled={!rowEditable} value={row.suggestion} placeholder="您有哪些可执行的改进建议？是否需要公司层面协调？" data-testid={`overall-suggestion-${row.targetUserId}`} onChange={(event) => updateOverall(row.targetUserId, 'suggestion', event.target.value)} /></label>
                              </div>
                            </div>
                          </td>
                        </tr>}
                      </Fragment>;
                    })}
                </tbody>
              </table>
            </div>
            <div className="worksheet-foot">
              <span>选择“优秀”或“较差”时，具体事项说明须填写不少于 10 个字的事实依据；其余等级说明选填。</span>
              <span>{open ? '修改后自动保存草稿；提交后不可自行修改，仅管理员可退回。' : '本周期已关闭，内容仅可回看。'}</span>
            </div>
          </section>
        </>}
    </div>

    <Modal
      open={submitDialog !== null}
      onClose={() => { if (!submitting) setSubmitDialog(null); }}
      title={submitDialog && submitDialog.ids.length === 0 ? '暂无可提交的评价' : '确认提交评价？'}
      footer={submitDialog && submitDialog.ids.length > 0
        ? <><Button variant="secondary" disabled={submitting} onClick={() => setSubmitDialog(null)}>再检查一下</Button><Button data-testid="confirm-worksheet-submit" loading={submitting} onClick={() => void executeSubmit()}><Send size={16} />确认提交{submitDialog.ids.length > 1 ? ` ${submitDialog.ids.length} 人` : ''}</Button></>
        : <Button variant="secondary" onClick={() => setSubmitDialog(null)}>返回检查</Button>}
    >
      {submitDialog && <>
        {submitDialog.ids.length > 0 && <div className="confirm-content">
          <Send size={26} />
          <p>您即将提交 <strong>{submitNames.length > 6 ? `${submitNames.slice(0, 6).join('、')} 等 ${submitNames.length} 人` : submitNames.join('、')}</strong> 的协同互评。</p>
          <ul><li>所选人员的全部评价项均已评分</li><li>优秀、较差项的具体事项说明均不少于 10 字</li><li>提交后不可自行修改，仅管理员可退回</li></ul>
        </div>}
        {submitDialog.skipped.length > 0 && <div className="submit-skipped">
          <strong>以下 {submitDialog.skipped.length} 人尚未完成{submitDialog.ids.length > 0 ? '，本次不会提交' : ''}：</strong>
          <ul>{submitDialog.skipped.slice(0, 8).map((entry) => <li key={entry.name}><b>{entry.name}</b><span>{entry.reason}</span></li>)}{submitDialog.skipped.length > 8 && <li><b>等 {submitDialog.skipped.length} 人</b></li>}</ul>
        </div>}
        {submitDialog.ids.length === 0 && submitDialog.skipped.length === 0 && <p>当前没有需要提交的评价。</p>}
      </>}
    </Modal>

    <Modal open={criteriaOpen} onClose={() => setCriteriaOpen(false)} title="评分标准" wide footer={<Button variant="secondary" onClick={() => setCriteriaOpen(false)}>关闭</Button>}>
      <p className="criteria-hint">以下为当前周期{period ? `「${period.name}」` : ''}适用的评分标准，共 {items.length} 项。</p>
      <div className="criteria-list" data-testid="criteria-modal">
        {items.map((item, index) => <article key={item.code}>
          <h3><span>{String(index + 1).padStart(2, '0')}</span>{item.title}</h3>
          {item.prompt && <p>{item.prompt}</p>}
          <dl>{LEVELS.map((level) => <div key={level.key}><dt className={`criteria-level is-${level.key}`}>{level.label} · {period ? period.scores[level.key] : level.defaultScore} 分</dt><dd>{item.anchors[level.key]}</dd></div>)}</dl>
        </article>)}
      </div>
    </Modal>
  </>;
}
