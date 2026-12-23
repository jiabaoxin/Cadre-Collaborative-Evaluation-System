import { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, Clock3, FileEdit, ListChecks, UsersRound } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { Period } from '@cadre/shared';
import { errorMessage, formatDate, queryString, request } from '../../api';
import { Button, Empty, ErrorState, Loading, StatusBadge } from '../../components/ui';
import { PeriodSelect, useAdmin } from './AdminShell';

interface Stats { evaluators: number; expected: number; submitted: number; draft: number; notStarted: number; completionRate: number }
export default function Dashboard() {
  const { periodId, period } = useAdmin();
  const [data, setData] = useState<{ period: Period; stats: Stats } | null>(null);
  const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [reload, setReload] = useState(0);
  const navigate = useNavigate();
  useEffect(() => {
    if (!periodId) { setLoading(false); setData(null); return; }
    let active = true; setLoading(true);
    request<{ period: Period; stats: Stats }>(`/api/admin/dashboard${queryString({ periodId })}`).then((result) => { if (active) { setData(result); setError(''); } }).catch((err) => { if (active) setError(errorMessage(err)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [periodId, reload]);
  if (!periodId) return <Empty title="暂无评价周期" description="请先在“周期与评分”中创建并开启周期。" />;
  if (loading) return <Loading label="正在汇总工作台数据…" />;
  if (error) return <ErrorState message={error} retry={() => setReload((value) => value + 1)} />;
  if (!data) return <Empty />;
  const cards = [
    { label: '参与评价人', value: data.stats.evaluators, unit: '人', icon: UsersRound, tone: 'blue' },
    { label: '已提交', value: data.stats.submitted, unit: '份', icon: CheckCircle2, tone: 'green' },
    { label: '草稿', value: data.stats.draft, unit: '份', icon: FileEdit, tone: 'amber' },
    { label: '未开始', value: data.stats.notStarted, unit: '份', icon: Clock3, tone: 'gray' },
  ];
  return <div className="admin-dashboard"><section className="admin-page-title"><div><span className="eyebrow">DASHBOARD</span><h1>评价工作台</h1><p>实时掌握 {data.period.name} 的整体评价进展。</p></div><div className="title-actions"><StatusBadge status={data.period.status} /><PeriodSelect /></div></section>
    <section className="dashboard-period-card"><div><span>当前统计周期</span><h2>{data.period.name}</h2><p>评价时间：{formatDate(data.period.startAt)} 至 {formatDate(data.period.endAt)}</p></div><Button onClick={() => navigate('/admin/progress')}>查看详细进度<ArrowRight size={17} /></Button></section>
    <div className="stat-grid">{cards.map(({ label, value, unit, icon: Icon, tone }) => <section className="stat-card" key={label}><div className={`stat-icon ${tone}`}><Icon size={22} /></div><p>{label}</p><div>{value}<small>{unit}</small></div></section>)}</div>
    <section className="card completion-card"><div className="section-heading"><div><h2>整体完成情况</h2><p>应提交 {data.stats.expected} 份，已提交 {data.stats.submitted} 份</p></div><strong className="completion-rate">{Math.round(data.stats.completionRate)}%</strong></div><div className="progress-track large" role="progressbar" aria-label="整体完成率" aria-valuenow={data.stats.completionRate} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${Math.min(100, data.stats.completionRate)}%` }} /></div><div className="completion-legend"><span><i className="green" />已提交 {data.stats.submitted}</span><span><i className="amber" />草稿 {data.stats.draft}</span><span><i className="gray" />未开始 {data.stats.notStarted}</span></div></section>
    <section className="dashboard-tip"><ListChecks size={21} /><div><strong>进度跟进建议</strong><p>{period?.status === 'open' ? '可在评价进度中按人员或部门查看详情，对误提交的评价可填写原因后退回。' : '该周期当前未开放，可查看历史进度与结果。'}</p></div></section>
  </div>;
}
