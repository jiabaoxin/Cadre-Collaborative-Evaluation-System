import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, ChevronUp, Search, UsersRound } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { EvaluationTask, Period } from '@cadre/shared';
import { ApiError, errorMessage, queryString, request } from '../api';
import { Empty, ErrorState, Input, Loading, StatusBadge } from './ui';

export function useEvaluationTasks(periodId: number | null) {
  const [data, setData] = useState<{ period: Period; items: EvaluationTask[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  useEffect(() => {
    let active = true;
    if (!periodId) { setData(null); setError(''); setLoading(false); return; }
    setLoading(true); setError('');
    (async () => {
      try {
        const result = await request<{ period: Period; items: EvaluationTask[] }>(`/api/evaluation-tasks${queryString({ periodId })}`);
        if (active) setData(result);
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiError && err.status === 404) setData(null);
        else setError(errorMessage(err));
      } finally { if (active) setLoading(false); }
    })();
    return () => { active = false; };
  }, [periodId, reloadKey]);
  const reload = useCallback(() => setReloadKey((value) => value + 1), []);
  return { data, loading, error, reload };
}

export default function EvaluationPeoplePanel({ tasks, selectedUserId }: { tasks: EvaluationTask[]; selectedUserId?: number | null }) {
  const [search, setSearch] = useState('');
  const [company, setCompany] = useState('');
  const [status, setStatus] = useState('');
  const [collapsed, setCollapsed] = useState(Boolean(selectedUserId));
  const navigate = useNavigate();
  const companies = useMemo(() => Array.from(new Set(tasks.map((task) => task.person.company))), [tasks]);
  const filtered = useMemo(() => tasks.filter((task) => {
    const haystack = `${task.person.name}${task.person.position}${task.person.departmentPath}${task.group.name}${task.group.fullPath}`.toLowerCase();
    return (!company || task.person.company === company) && (!status || task.status === status) && (!search.trim() || haystack.includes(search.trim().toLowerCase()));
  }), [tasks, search, company, status]);
  const selected = tasks.find((task) => task.targetUserId === selectedUserId);

  function select(task: EvaluationTask) {
    const suffix = queryString({ periodId: task.periodId });
    navigate(task.evaluationId ? `/evaluations/${task.evaluationId}${suffix}` : `/evaluate/${task.periodId}/${task.targetUserId}${suffix}`);
    if (window.matchMedia('(max-width: 700px)').matches) setCollapsed(true);
  }

  return <aside className={`people-panel ${collapsed ? 'is-collapsed' : ''}`} aria-label="互评人员列表">
    <div className="people-panel-heading"><div><UsersRound size={18} /><strong>互评人员</strong><span>{tasks.length}</span></div><button type="button" className="people-collapse" onClick={() => setCollapsed((value) => !value)} aria-expanded={!collapsed} aria-label={collapsed ? '展开人员列表' : '收起人员列表'}>{collapsed ? <ChevronDown size={18} /> : <ChevronUp size={18} />}</button></div>
    {collapsed && selected && <button type="button" className="mobile-selected-person" onClick={() => setCollapsed(false)}><span>{selected.person.name}</span><small>{selected.person.position}</small><ChevronDown size={16} /></button>}
    <div className="people-panel-content">
      <div className="people-filters"><div className="search-box"><Search size={16} /><Input aria-label="搜索姓名、岗位或互评组" placeholder="搜索姓名 / 岗位 / 互评组" value={search} onChange={(event) => setSearch(event.target.value)} /></div><div><select className="input select" aria-label="按公司筛选人员" value={company} onChange={(event) => setCompany(event.target.value)}><option value="">全部公司</option>{companies.map((name) => <option key={name}>{name}</option>)}</select><select className="input select" aria-label="按状态筛选人员" value={status} onChange={(event) => setStatus(event.target.value)}><option value="">全部状态</option><option value="not_started">未开始</option><option value="draft">草稿</option><option value="submitted">已提交</option></select></div></div>
      <div className="people-filter-count">当前显示 {filtered.length} 人{(search || company || status) && <button type="button" onClick={() => { setSearch(''); setCompany(''); setStatus(''); }}>清除筛选</button>}</div>
      <div className="people-list">{filtered.length === 0 ? <Empty title="没有匹配的人员" description="请调整姓名、岗位、公司或状态筛选。" /> : filtered.map((task) => <button type="button" data-testid="task-card" aria-current={selectedUserId === task.targetUserId ? 'true' : undefined} className={`person-task-row ${selectedUserId === task.targetUserId ? 'selected' : ''}`} key={task.targetUserId} onClick={() => select(task)}>
        <span className="person-row-main"><strong>{task.person.name}</strong><small>{task.person.position || '岗位未设置'}</small></span><span className="person-row-meta"><span>{task.person.departmentPath}</span><small>互评组：{task.group.name}</small></span><span className="person-row-end"><StatusBadge status={task.status} /><ChevronRight size={17} /></span>
      </button>)}</div>
    </div>
  </aside>;
}

export function PeoplePanelState({ loading, error, retry }: { loading: boolean; error: string; retry: () => void }) {
  if (loading) return <aside className="people-panel"><Loading label="加载人员…" /></aside>;
  if (error) return <aside className="people-panel"><ErrorState message={error} retry={retry} /></aside>;
  return null;
}
