import { useEffect } from 'react';
import { ArrowRight, CheckCircle2, UserRound } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import EvaluationPeoplePanel, { PeoplePanelState, useEvaluationTasks } from '../components/EvaluationPeoplePanel';
import PeriodSwitcher, { defaultTaskPeriod, useAvailablePeriods } from '../components/PeriodSwitcher';
import { Empty, ErrorState, Loading, StatusBadge } from '../components/ui';

export default function EvaluatorHome() {
  const { periods, loading: periodsLoading, error: periodsError, reload: reloadPeriods } = useAvailablePeriods();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedId = Number(searchParams.get('periodId')) || null;
  const selectedPeriodId = requestedId && periods.some((period) => period.id === requestedId) ? requestedId : null;
  const { data, loading, error, reload } = useEvaluationTasks(selectedPeriodId);
  const selectedPeriod = periods.find((period) => period.id === selectedPeriodId) || null;

  useEffect(() => {
    if (periodsLoading || selectedPeriodId || periods.length === 0) return;
    const fallback = defaultTaskPeriod(periods);
    if (fallback) setSearchParams({ periodId: String(fallback.id) }, { replace: true });
  }, [periods, periodsLoading, selectedPeriodId, setSearchParams]);

  const submitted = data?.items.filter((item) => item.status === 'submitted').length || 0;
  const total = data?.items.length || 0;
  const percent = total ? Math.round(submitted / total * 100) : 0;

  return <div className="evaluator-home">
    <section className="welcome-row"><div><h1>协同互评</h1></div><div className="home-period-toolbar home-heading-toolbar"><PeriodSwitcher periods={periods} value={selectedPeriodId} disabled={periodsLoading} onChange={(periodId) => setSearchParams({ periodId: String(periodId) })} />{selectedPeriod && <StatusBadge status={selectedPeriod.status} />}</div></section>
    {periodsLoading ? <div className="card"><Loading label="正在加载评价周期…" /></div> : periodsError ? <ErrorState message={periodsError} retry={reloadPeriods} /> : periods.length === 0 ? <Empty title="暂无可用评价周期" description="开放或已关闭的周期会显示在这里。" /> : !selectedPeriodId ? <div className="card"><Loading label="正在选择最近有效周期…" /></div> : <>
      {data && <section className="progress-card"><div className="progress-copy"><span className="progress-icon"><CheckCircle2 size={24} /></span><div><p>{data.period.name} · 完成进度</p><div className="progress-number">已提交 <strong>{submitted}</strong><span> / {total}</span></div></div><div className="progress-percent">{percent}<small>%</small></div></div><div className="progress-track" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={`已提交${submitted}项，共${total}项`}><span style={{ width: `${percent}%` }} /></div><div className="progress-foot"><span>{submitted === total ? '全部评价已完成，感谢您的认真反馈' : `还有 ${total - submitted} 位人员待完成`}</span><span>{data.period.status === 'open' ? '草稿会自动保存' : '历史表单只读回看'}</span></div></section>}
      {selectedPeriod?.status === 'closed' && <div className="history-notice">本周期已关闭，已有草稿和提交表单可回看；未开始的人员不可新建评价。</div>}
      {loading || error ? <PeoplePanelState loading={loading} error={error} retry={reload} /> : !data ? <Empty title="当前周期暂无评价任务" description="请切换其他周期，或联系管理员确认人员配置。" /> : <div className="evaluation-workspace home-workspace"><EvaluationPeoplePanel tasks={data.items} /><section className="person-welcome-panel"><div className="person-welcome-icon"><UserRound size={34} /></div><span className="eyebrow">START A REVIEW</span><h2>从左侧选择一位人员{data.period.status === 'open' ? '开始评价' : '查看表单'}</h2><p>人员列表展示其岗位、实际所属部门与互评组。选择后，评价表会直接显示在右侧。</p><div className="welcome-steps"><div><span>1</span>选择互评人员<ArrowRight size={16} /></div><div><span>2</span>{data.period.status === 'open' ? '完成各项行为评价' : '查看历史评价内容'}<ArrowRight size={16} /></div><div><span>3</span>{data.period.status === 'open' ? '填写事实说明并提交' : '只读回看，不可修改'}</div></div><small>{data.period.status === 'open' ? '已提交的表单可随时回看，草稿会自动保存。' : '本周期已关闭，所有内容仅供回看。'}</small></section></div>}
    </>}
  </div>;
}
