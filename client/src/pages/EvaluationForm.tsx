import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowLeft, ArrowRight, BriefcaseBusiness, Check, CheckCircle2, Clock3, Lock, Save, Send } from 'lucide-react';
import { useBlocker, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { LEVELS, meaningfulLength, formatScore } from '@cadre/shared';
import type { EvaluationPayload, EvaluationTask, EvaluationView, LevelKey } from '@cadre/shared';
import { errorMessage, formatDate, jsonBody, queryString, request } from '../api';
import EvaluationPeoplePanel, { PeoplePanelState, useEvaluationTasks } from '../components/EvaluationPeoplePanel';
import PeriodSwitcher, { useAvailablePeriods } from '../components/PeriodSwitcher';
import { Button, Empty, ErrorState, Field, Loading, Modal, StatusBadge, Textarea, useToast } from '../components/ui';

function toPayload(evaluation: EvaluationView): EvaluationPayload {
  return {
    periodId: evaluation.periodId, targetUserId: evaluation.targetUserId,
    scores: evaluation.scores.map(({ itemCode, level, comment }) => ({ itemCode, level, comment })),
    reason: evaluation.reason, positive: evaluation.positive, improvement: evaluation.improvement, suggestion: evaluation.suggestion,
  };
}

export default function EvaluationForm() {
  const { evaluationId, periodId, targetUserId } = useParams();
  const [urlParams, setUrlParams] = useSearchParams();
  const requestedPeriodId = periodId ? Number(periodId) : Number(urlParams.get('periodId')) || null;
  const { periods, loading: periodsLoading, error: periodsError, reload: reloadPeriods } = useAvailablePeriods();
  const selectedAvailablePeriod = periods.find((period) => period.id === requestedPeriodId) || null;
  const { data: taskData, loading: tasksLoading, error: tasksError, reload: reloadTasks } = useEvaluationTasks(requestedPeriodId);
  const [evaluation, setEvaluation] = useState<EvaluationView | null>(null);
  const [payload, setPayload] = useState<EvaluationPayload | null>(null);
  const [loading, setLoading] = useState(true); const [loadError, setLoadError] = useState(''); const [creationNotice, setCreationNotice] = useState('');
  const [dirty, setDirty] = useState(false); const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [confirmOpen, setConfirmOpen] = useState(false); const [submitting, setSubmitting] = useState(false); const [validationError, setValidationError] = useState(''); const [reloadKey, setReloadKey] = useState(0);
  const payloadRef = useRef<EvaluationPayload | null>(null);
  const navigate = useNavigate(); const toast = useToast();
  const readOnly = evaluation ? evaluation.status === 'submitted' || evaluation.period.status !== 'open' : true;
  const isHistory = evaluation ? evaluation.period.status !== 'open' : false;

  useEffect(() => { payloadRef.current = payload; }, [payload]);
  useEffect(() => {
    let active = true;
    if (!evaluationId) {
      if (!periodId) { setLoading(false); setCreationNotice('请先从人员列表选择评价周期。'); return; }
      if (periodsLoading) return;
      if (!selectedAvailablePeriod || selectedAvailablePeriod.status !== 'open') {
        setLoading(false); setEvaluation(null); setPayload(null); setCreationNotice('本周期已关闭或不可用，未开始的评价不可新建。'); return;
      }
    }
    setCreationNotice(''); setLoading(true); setLoadError(''); setEvaluation(null); setPayload(null);
    (async () => {
      try {
        const result = evaluationId
          ? await request<{ evaluation: EvaluationView }>(`/api/evaluations/${evaluationId}`)
          : await request<{ evaluation: EvaluationView }>('/api/evaluations/draft', { method: 'PUT', body: jsonBody({ periodId: Number(periodId), targetUserId: Number(targetUserId), scores: [], reason: '', positive: '', improvement: '', suggestion: '' }) });
        if (!active) return;
        setEvaluation(result.evaluation); setPayload(toPayload(result.evaluation)); setDirty(false);
        const suffix = queryString({ periodId: result.evaluation.periodId });
        if (!evaluationId) navigate(`/evaluations/${result.evaluation.id}${suffix}`, { replace: true });
        else if (Number(urlParams.get('periodId')) !== result.evaluation.periodId) setUrlParams({ periodId: String(result.evaluation.periodId) }, { replace: true });
      } catch (error) { if (active) setLoadError(errorMessage(error)); }
      finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [evaluationId, periodId, targetUserId, reloadKey, navigate, periodsLoading, selectedAvailablePeriod, setUrlParams]);

  const saveDraft = useCallback(async (automatic = false) => {
    const snapshot = payloadRef.current;
    if (!snapshot || readOnly) return false;
    setSaveState('saving'); setValidationError('');
    try {
      const result = await request<{ evaluation: EvaluationView }>('/api/evaluations/draft', { method: 'PUT', body: jsonBody(snapshot) });
      setEvaluation(result.evaluation);
      if (JSON.stringify(payloadRef.current) === JSON.stringify(snapshot)) setDirty(false);
      setSaveState('saved'); if (!automatic) toast('草稿已保存'); reloadTasks(); return true;
    } catch (error) { setSaveState('error'); if (!automatic) toast(errorMessage(error), 'error'); return false; }
  }, [readOnly, toast, reloadTasks]);
  useEffect(() => {
    if (!dirty || readOnly || !payload) return;
    const timer = window.setTimeout(() => { void saveDraft(true); }, 1000);
    return () => window.clearTimeout(timer);
  }, [payload, dirty, readOnly, saveDraft]);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && !readOnly && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (dirty && !readOnly) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', beforeUnload);
    return () => window.removeEventListener('beforeunload', beforeUnload);
  }, [dirty, readOnly]);

  const selectedCount = payload?.scores.filter((score) => score.level).length || 0;
  const currentTotal = payload?.scores.reduce((sum, score) => sum + (score.level && evaluation ? evaluation.period.scores[score.level] : 0), 0) || 0;
  const itemCount = evaluation?.scores.length || 0;
  function updateScore(itemCode: string, level: LevelKey) {
    if (readOnly) return;
    setPayload((current) => current ? { ...current, scores: current.scores.map((score) => score.itemCode === itemCode ? { ...score, level } : score) } : current); setDirty(true); setValidationError('');
  }
  function updateText(key: 'positive' | 'improvement' | 'suggestion', value: string) {
    if (readOnly) return;
    setPayload((current) => current ? { ...current, [key]: value } : current); setDirty(true); setValidationError('');
  }
  function updateComment(itemCode: string, comment: string) {
    if (readOnly) return;
    setPayload((current) => current ? { ...current, scores: current.scores.map((score) => score.itemCode === itemCode ? { ...score, comment } : score) } : current); setDirty(true); setValidationError('');
  }
  function checkComplete(): boolean {
    if (!payload || readOnly) return false;
    const missing = payload.scores.filter((score) => !score.level).length;
    if (missing) { setValidationError(`还有 ${missing} 个评价项目未选择等级，请完成后再提交。`); return false; }
    const invalidComment = payload.scores.find((score) => (score.level === 'excellent' || score.level === 'poor') && meaningfulLength(score.comment) < 10);
    if (invalidComment) {
      const title = evaluation?.scores.find((item) => item.itemCode === invalidComment.itemCode)?.title || '该评价项';
      setValidationError(`“${title}”选择了优秀或较差，具体事项说明去除空白后至少需 10 个字。`); return false;
    }
    setValidationError(''); return true;
  }
  async function submit() {
    if (!evaluation || readOnly || !checkComplete()) { setConfirmOpen(false); return; }
    setSubmitting(true);
    try {
      if (dirty && !(await saveDraft(true))) throw new Error('草稿保存失败，请检查网络后重试');
      const result = await request<{ evaluation: EvaluationView }>(`/api/evaluations/${evaluation.id}/submit`, { method: 'POST' });
      setEvaluation(result.evaluation); setPayload(toPayload(result.evaluation)); setDirty(false); setConfirmOpen(false); reloadTasks(); toast('评价提交成功'); window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (error) { toast(errorMessage(error), 'error'); }
    finally { setSubmitting(false); }
  }
  async function goNext() {
    if (!evaluation || evaluation.period.status !== 'open') return;
    try {
      const result = await request<{ items: EvaluationTask[] }>(`/api/evaluation-tasks${queryString({ periodId: evaluation.periodId })}`);
      const next = result.items.find((task) => task.status !== 'submitted' && task.targetUserId !== evaluation.targetUserId);
      if (!next) { navigate(`/${queryString({ periodId: evaluation.periodId })}`); return; }
      const suffix = queryString({ periodId: evaluation.periodId });
      navigate(next.evaluationId ? `/evaluations/${next.evaluationId}${suffix}` : `/evaluate/${next.periodId}/${next.targetUserId}${suffix}`);
    } catch (error) { toast(errorMessage(error), 'error'); }
  }

  let formContent: ReactNode;
  if (creationNotice) formContent = <Empty title="历史周期不可新建" description={creationNotice} action={<Button variant="secondary" onClick={() => navigate(`/${queryString({ periodId: requestedPeriodId })}`)}>返回人员列表</Button>} />;
  else if (loading || (!evaluationId && periodsLoading)) formContent = <div className="card"><Loading label="正在打开评价表…" /></div>;
  else if (loadError) formContent = <ErrorState message={loadError} retry={() => setReloadKey((value) => value + 1)} />;
  else if (!evaluation || !payload) formContent = <Empty title="评价表不存在" />;
  else formContent = <>
    <button className="back-link" onClick={() => navigate(`/${queryString({ periodId: evaluation.periodId })}`)}><ArrowLeft size={17} />人员列表</button>
    <section className="evaluation-title-card person-evaluation-title"><div><div className="title-meta"><span>{evaluation.person.company}</span><StatusBadge status={evaluation.status} /></div><h1>{evaluation.person.name}</h1><p className="person-position"><BriefcaseBusiness size={15} />{evaluation.person.position || '岗位未设置'}</p><div className="leader-inline">实际部门：{evaluation.person.departmentPath}</div></div><div className="form-total"><span>{readOnly ? '本表总分' : '当前得分'}</span><strong>{formatScore(readOnly ? evaluation.totalScore : currentTotal)}</strong><small>满分 {evaluation.period.scores.excellent * itemCount} 分</small></div></section>
    {isHistory && <section className="history-form-banner"><Lock size={21} /><div><h2>{evaluation.period.status === 'closed' ? '本周期已关闭，仅可回看' : '本周期未开放，仅可回看'}</h2><p>所有评分和文字内容均为只读，不能保存、提交或继续评价下一人员。</p></div></section>}
    {evaluation.status === 'submitted' && <section className="receipt-banner"><CheckCircle2 size={25} /><div><h2>评价已提交，感谢您的反馈</h2><p>提交时间：{formatDate(evaluation.submittedAt)} · 电子签署：{evaluation.evaluatorName}</p></div>{!isHistory && <Button variant="secondary" onClick={() => void goNext()}>评价下一人员<ArrowRight size={16} /></Button>}</section>}
    {evaluation.returnReason && !readOnly && <div className="return-notice"><strong>管理员退回说明</strong><p>{evaluation.returnReason}</p></div>}
    <div className="evaluation-layout evaluation-form-only"><form className="evaluation-form" onSubmit={(event) => { event.preventDefault(); if (checkComplete()) setConfirmOpen(true); }}>
      <section className="form-section-intro"><span>01</span><div><h2>{itemCount}维协同评价</h2><p>请依据与本人实际协作经历选择最符合的一档，每项均需选择。</p></div><small>{selectedCount} / {itemCount} 已评价</small></section>
      {evaluation.scores.map((item, index) => {
        const input = payload.scores.find((score) => score.itemCode === item.itemCode);
        const commentRequired = input?.level === 'excellent' || input?.level === 'poor';
        const commentLength = meaningfulLength(input?.comment || '');
        const commentError = commentRequired && commentLength < 10 ? `有效字数不足，还需 ${10 - commentLength} 字（优秀/较差须填写具体事实依据）` : undefined;
        return <fieldset className="score-item" key={item.itemCode} disabled={readOnly}><legend><span className="item-number">{String(index + 1).padStart(2, '0')}</span><span><strong>{item.title}</strong><small>{item.prompt}</small></span></legend><div className="anchor-grid" role="radiogroup" aria-label={item.title}>{LEVELS.map((level) => <label className={`anchor-card ${input?.level === level.key ? 'selected' : ''}`} data-testid={`rating-${item.itemCode}-${level.key}`} key={level.key}><input type="radio" name={item.itemCode} value={level.key} checked={input?.level === level.key} onChange={() => updateScore(item.itemCode, level.key)} /><span className="anchor-head"><strong>{level.label}</strong><small>{evaluation.period.scores[level.key]} 分</small><i>{input?.level === level.key && <Check size={14} />}</i></span><span className="anchor-description">{item.anchors[level.key]}</span></label>)}</div><Field label={`具体事项说明（${commentRequired ? '必填' : '选填'}）`} required={commentRequired} hint={commentRequired ? `${commentLength} / 至少 10 字` : `${commentLength} 字`} error={commentError} htmlFor={`comment-${item.itemCode}`}><Textarea id={`comment-${item.itemCode}`} rows={3} aria-required={commentRequired} aria-invalid={Boolean(commentError)} className={commentError ? 'is-invalid' : ''} placeholder={commentRequired ? '选择优秀/较差时必填：请填写具体事实依据，不少于10字' : '选填：可记录具体协作事实；选择优秀/较差时必填且不少于10字'} value={input?.comment || ''} onChange={(event) => updateComment(item.itemCode, event.target.value)} /></Field></fieldset>;
      })}
      <section className="form-section-intro overall"><span>02</span><div><h2>综合评价</h2><p>具体、客观的描述更能帮助本人与团队持续改进。</p></div></section>
      <div className="overall-fields"><Field label="值得肯定的协同表现（选填）" htmlFor="positive"><Textarea id="positive" rows={3} disabled={readOnly} placeholder="哪些协同表现给您留下了深刻印象？" value={payload.positive} onChange={(e) => updateText('positive', e.target.value)} /></Field><Field label="需要改进的问题（选填）" htmlFor="improvement"><Textarea id="improvement" rows={3} disabled={readOnly} placeholder="哪些具体问题影响了协作效率或结果？" value={payload.improvement} onChange={(e) => updateText('improvement', e.target.value)} /></Field><Field label="建议（含是否需要公司协调）（选填）" htmlFor="suggestion"><Textarea id="suggestion" rows={3} disabled={readOnly} placeholder="您有哪些可执行的改进建议？是否需要公司层面协调？" value={payload.suggestion} onChange={(e) => updateText('suggestion', e.target.value)} /></Field></div>
      {validationError && <div className="form-error" role="alert">{validationError}</div>}
      {!readOnly && <div className="form-actions"><div className="save-status">{saveState === 'saving' ? <><Clock3 size={15} />正在保存…</> : saveState === 'saved' ? <><CheckCircle2 size={15} />草稿已保存</> : saveState === 'error' ? '自动保存失败，请手动保存' : '内容变更后将自动保存'}</div><div><Button type="button" data-testid="save-draft" variant="secondary" loading={saveState === 'saving'} onClick={() => void saveDraft(false)}><Save size={16} />保存草稿</Button><Button type="submit" data-testid="submit-evaluation"><Send size={16} />提交评价</Button></div></div>}
      {readOnly && <div className="form-actions read-only-actions"><span>{isHistory ? '历史周期内容仅供回看。' : '此表已锁定，如需修改请联系管理员退回。'}</span>{!isHistory && <Button type="button" onClick={() => void goNext()}>评价下一人员<ArrowRight size={16} /></Button>}</div>}
    </form></div>
  </>;

  const selectedUserId = evaluation?.targetUserId ?? (targetUserId ? Number(targetUserId) : null);
  return <div className="evaluation-page"><div className="form-period-toolbar"><PeriodSwitcher periods={periods} value={evaluation?.periodId ?? requestedPeriodId} disabled={periodsLoading} onChange={(nextPeriodId) => navigate(`/${queryString({ periodId: nextPeriodId })}`)} /><span>切换周期将返回人员列表</span></div>{periodsError && <div className="form-error">周期列表加载失败：{periodsError}<Button size="sm" variant="ghost" onClick={reloadPeriods}>重试</Button></div>}<div className="evaluation-workspace">{tasksLoading || tasksError ? <PeoplePanelState loading={tasksLoading} error={tasksError} retry={reloadTasks} /> : taskData ? <EvaluationPeoplePanel tasks={taskData.items} selectedUserId={selectedUserId} /> : <aside className="people-panel"><Empty title="暂无互评人员" /></aside>}<div className="evaluation-main">{formContent}</div></div>
    {evaluation && !isHistory && <Modal open={confirmOpen} onClose={() => !submitting && setConfirmOpen(false)} title="确认提交评价？" footer={<><Button variant="secondary" disabled={submitting} onClick={() => setConfirmOpen(false)}>再检查一下</Button><Button data-testid="confirm-submit" loading={submitting} onClick={() => void submit()}>确认提交</Button></>}><div className="confirm-content"><Send size={26} /><p>您即将提交对 <strong>{evaluation.person.name}（{evaluation.group.fullPath}）</strong> 的评价。</p><ul><li>{itemCount} 项评价均已选择</li><li>优秀、较差项目的具体说明均不少于 10 字</li><li>提交后不可自行修改，仅管理员可退回</li></ul></div></Modal>}
    <Modal open={blocker.state === 'blocked'} onClose={() => blocker.reset?.()} title="有尚未保存的修改" footer={<><Button variant="secondary" onClick={() => blocker.reset?.()}>继续填写</Button><Button variant="danger" onClick={() => blocker.proceed?.()}>放弃修改并离开</Button></>}><p>离开或切换人员将丢失最近一次自动保存后的修改，确定离开吗？</p></Modal></div>;
}
