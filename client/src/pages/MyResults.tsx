import { useEffect, useState } from 'react';
import { BarChart3, Building2, CheckCircle2, LockKeyhole, UserRound, UsersRound } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import type { MyDepartmentResult } from '@cadre/shared';
import { formatScore } from '@cadre/shared';
import { ApiError, errorMessage, queryString, request } from '../api';
import FiveDimensionRadar from '../components/FiveDimensionRadar';
import PeriodSwitcher, { defaultResultPeriod, useAvailablePeriods } from '../components/PeriodSwitcher';
import { Empty, ErrorState, Loading } from '../components/ui';

type Scope = 'person' | 'department';
type EmptyKind = 'open' | 'unpublished' | 'empty' | null;
export default function MyResults() {
  const [scope, setScope] = useState<Scope>('person');
  const { periods, loading: periodsLoading, error: periodsError, reload: reloadPeriods } = useAvailablePeriods();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedId = Number(searchParams.get('periodId')) || null;
  const selectedPeriodId = requestedId && periods.some((period) => period.id === requestedId) ? requestedId : null;
  const period = periods.find((item) => item.id === selectedPeriodId) || null;
  const [result, setResult] = useState<MyDepartmentResult | null>(null);
  const [loading, setLoading] = useState(true); const [emptyKind, setEmptyKind] = useState<EmptyKind>(null); const [error, setError] = useState(''); const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (periodsLoading || selectedPeriodId || periods.length === 0) return;
    const fallback = defaultResultPeriod(periods);
    if (fallback) setSearchParams({ periodId: String(fallback.id) }, { replace: true });
  }, [periods, periodsLoading, selectedPeriodId, setSearchParams]);
  useEffect(() => {
    let active = true;
    setResult(null); setError(''); setEmptyKind(null);
    if (!selectedPeriodId || !period) { setLoading(periodsLoading); return; }
    if (period.status === 'open') { setEmptyKind('open'); setLoading(false); return; }
    if (!period.resultPublishedAt) { setEmptyKind('unpublished'); setLoading(false); return; }
    setLoading(true);
    const endpoint = scope === 'person' ? '/api/my/person-result' : '/api/my/department-result';
    request<MyDepartmentResult>(`${endpoint}${queryString({ periodId: selectedPeriodId })}`).then((data) => {
      if (!active) return;
      if (!data.evaluationCount) setEmptyKind('empty'); else setResult(data);
    }).catch((err) => {
      if (!active) return;
      if (err instanceof ApiError && [400, 403, 404].includes(err.status)) setEmptyKind('empty'); else setError(errorMessage(err));
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [selectedPeriodId, period, scope, reloadKey, periodsLoading]);

  const isPerson = scope === 'person';
  let emptyTitle = '暂无可用评价周期'; let emptyDescription = '开放或已关闭的周期会显示在这里。';
  if (emptyKind === 'open') { emptyTitle = '本周期仍在进行中'; emptyDescription = '评价结果将在周期关闭并由管理员发布后开放查看，您也可以切换其他已发布周期。'; }
  if (emptyKind === 'unpublished') { emptyTitle = '本周期结果尚未发布'; emptyDescription = '该周期已关闭，但结果暂未发布。请稍后查看或切换其他已发布周期。'; }
  if (emptyKind === 'empty') { emptyTitle = '本周期无有效评价'; emptyDescription = isPerson ? '当前周期没有属于您的有效评价汇总，可切换本部门汇总或其他周期查看。' : '当前周期没有本部门的有效评价汇总，可切换个人得分或其他周期查看。'; }

  return <div className="results-page"><section className="welcome-row results-heading"><div><h1>我的结果</h1></div>{result && <span className="published-badge"><CheckCircle2 size={16} />结果已发布</span>}</section>
    <div className="results-tabs-row"><div className="segmented result-scope-tabs" role="tablist" aria-label="结果范围"><button type="button" role="tab" aria-selected={isPerson} className={isPerson ? 'active' : ''} onClick={() => setScope('person')}><UserRound size={17} />我的个人得分</button><button type="button" role="tab" aria-selected={!isPerson} className={!isPerson ? 'active' : ''} onClick={() => setScope('department')}><Building2 size={17} />本部门汇总</button></div><div className="results-heading-tools"><div className="home-period-toolbar results-period-toolbar"><PeriodSwitcher periods={periods} value={selectedPeriodId} disabled={periodsLoading} testId="result-period-switcher" label="选择结果周期" onChange={(periodId) => setSearchParams({ periodId: String(periodId) })} />{period && !result && <span className="selected-period-note">{period.status === 'open' ? '进行中' : period.resultPublishedAt ? '结果已发布' : '已关闭 · 未发布'}</span>}</div></div></div>
    {periodsLoading ? <div className="card"><Loading label="正在加载结果周期…" /></div> : periodsError ? <ErrorState message={periodsError} retry={reloadPeriods} /> : periods.length === 0 || !period ? <div className="card"><Empty title={emptyTitle} description={emptyDescription} /></div> : loading ? <div className="card"><Loading label={isPerson ? '正在获取个人得分…' : '正在获取部门结果…'} /></div> : error ? <ErrorState message={error} retry={() => setReloadKey((value) => value + 1)} /> : emptyKind || !result ? <div className="card"><Empty title={emptyTitle} description={emptyDescription} /></div> : <>
      <section className="result-context"><div><span>{isPerson ? '被评价人' : '所属互评组'}</span><h2>{isPerson ? result.person?.name : result.group.name}</h2>{isPerson ? <p>{result.person?.position || '岗位未设置'} · 实际部门：{result.person?.departmentPath}</p> : <p>{result.group.fullPath}</p>}<small className="result-group-line">{result.period.name} · 互评组：{result.group.fullPath}</small></div><LockKeyhole size={23} /><span>{isPerson ? '仅包含您本人的匿名汇总，不展示其他人员结果或单份评价明细' : '仅包含本组匿名汇总，不展示评价人身份、其他组结果或单份评价明细'}</span></section>
      <div className="result-layout"><section className="average-hero-card"><div className="result-hero-icon"><BarChart3 size={25} /></div><p>{isPerson ? '我的个人平均总分' : '本部门平均总分'}</p><div className="average-number" data-testid="my-average-total">{formatScore(result.averageTotal)}<span>分</span></div><div className="average-max">满分 {formatScore(result.maxTotal)} 分</div><div className="valid-count"><UsersRound size={17} /><span>有效评价<strong>{result.evaluationCount}</strong>份</span></div></section><section className="result-radar-card" data-testid="my-department-radar"><div className="section-heading"><div><h2>{result.items.length}维平均分</h2><p>各评价项目有效评分的算术平均值</p></div></div><FiveDimensionRadar title={`${isPerson ? '个人' : '部门'}${result.items.length}维评价`} items={result.items.map((item) => ({ itemCode: item.itemCode, title: item.title, shortTitle: item.shortTitle, value: item.average, maxScore: item.maxScore }))} /></section></div><p className="result-note">结果保留两位小数。雷达图用于直观呈现，准确数值请同时参考图下方数值列表。</p>
    </>}
  </div>;
}
