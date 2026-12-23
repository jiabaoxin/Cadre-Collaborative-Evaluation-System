import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { BellRing, ChevronRight, FolderGit2, RotateCcw, Search, UsersRound } from 'lucide-react';
import type { AuthUser, Department, EvaluationTask, Leader } from '@cadre/shared';
import { errorMessage, formatDate, jsonBody, queryString, request } from '../../api';
import { Button, Drawer, Empty, ErrorState, Field, Input, Loading, Modal, Pagination, StatusBadge, Textarea, useToast } from '../../components/ui';
import { PeriodSelect, useAdmin } from './AdminShell';

interface ProgressRow {
  userId?: number; groupId?: string; id?: number | string; name: string; phone?: string; company: string;
  departmentName?: string; departmentPath?: string; groupName?: string; groupPath?: string; leaders?: Leader[];
  department?: Department; submitted: number; draft: number; notStarted: number; total: number; completionRate: number;
  remindCount?: number; lastRemindedAt?: string | null;
}
interface ProgressResponse { items: ProgressRow[]; total: number; page: number; pageSize: number }

export default function Progress() {
  const { periodId, period } = useAdmin();
  const [view, setView] = useState<'people' | 'departments'>('people');
  const [search, setSearch] = useState(''); const [appliedSearch, setAppliedSearch] = useState('');
  const [company, setCompany] = useState(''); const [status, setStatus] = useState('');
  const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20);
  const [data, setData] = useState<ProgressResponse>({ items: [], total: 0, page: 1, pageSize: 20 });
  const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [reload, setReload] = useState(0);
  const [selectedUser, setSelectedUser] = useState<number | null>(null);
  const [detail, setDetail] = useState<{ user: AuthUser; items: EvaluationTask[] } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [returnTask, setReturnTask] = useState<EvaluationTask | null>(null);
  const [reason, setReason] = useState(''); const [returning, setReturning] = useState(false);
  const [remindingId, setRemindingId] = useState<number | null>(null);
  const toast = useToast();

  useEffect(() => {
    if (!periodId) { setLoading(false); return; }
    let active = true; setLoading(true); setError('');
    request<ProgressResponse>(`/api/admin/progress${queryString({ periodId, view, search: appliedSearch, company, status, page, pageSize })}`).then((result) => { if (active) setData(result); }).catch((err) => { if (active) setError(errorMessage(err)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [periodId, view, appliedSearch, company, status, page, pageSize, reload]);

  async function openUser(userId: number) {
    if (!periodId) return;
    setSelectedUser(userId); setDetail(null); setDetailLoading(true);
    try { setDetail(await request<{ user: AuthUser; items: EvaluationTask[] }>(`/api/admin/progress/users/${userId}${queryString({ periodId })}`)); }
    catch (err) { toast(errorMessage(err), 'error'); setSelectedUser(null); }
    finally { setDetailLoading(false); }
  }
  function changeView(next: 'people' | 'departments') { setView(next); setPage(1); setStatus(''); }
  function applySearch(event: FormEvent) { event.preventDefault(); setAppliedSearch(search.trim()); setPage(1); }
  async function remind(target: { userId?: number; name: string }) {
    if (!target.userId || !periodId || remindingId !== null) return;
    setRemindingId(target.userId);
    try {
      const result = await request<{ reminder: { createdAt: string }; wecom?: { status: string; message: string } }>(`/api/admin/progress/users/${target.userId}/remind${queryString({ periodId })}`, { method: 'POST' });
      toast(result.wecom?.message || `已向 ${target.name} 发送催办提醒`, result.wecom?.status === 'failed' || result.wecom?.status === 'unbound' ? 'info' : 'success');
      setData((current) => ({ ...current, items: current.items.map((item) => item.userId === target.userId
        ? { ...item, remindCount: (item.remindCount ?? 0) + 1, lastRemindedAt: result.reminder.createdAt } : item) }));
    } catch (err) { toast(errorMessage(err), 'error'); }
    finally { setRemindingId(null); }
  }
  async function returnEvaluation() {
    if (!returnTask?.evaluationId || !reason.trim()) return;
    setReturning(true);
    try {
      await request(`/api/admin/evaluations/${returnTask.evaluationId}/return`, { method: 'POST', body: jsonBody({ reason: reason.trim() }) });
      toast('评价已退回为草稿'); setReturnTask(null); setReason(''); setReload((value) => value + 1);
      if (selectedUser && periodId) setDetail(await request<{ user: AuthUser; items: EvaluationTask[] }>(`/api/admin/progress/users/${selectedUser}${queryString({ periodId })}`));
    } catch (err) { toast(errorMessage(err), 'error'); }
    finally { setReturning(false); }
  }

  return <div className="progress-page" data-testid="progress-page"><section className="admin-page-title"><div><span className="eyebrow">PROGRESS</span><h1>评价进度</h1><p>人员与互评组进度同页查看，点击人员可展开其全部人员评价任务。</p></div><div className="title-actions"><PeriodSelect /></div></section>
    <div className="segmented" role="tablist" aria-label="进度视图"><button role="tab" aria-selected={view === 'people'} className={view === 'people' ? 'active' : ''} onClick={() => changeView('people')}><UsersRound size={17} />按人员查看</button><button role="tab" aria-selected={view === 'departments'} className={view === 'departments' ? 'active' : ''} onClick={() => changeView('departments')}><FolderGit2 size={17} />按互评组查看</button></div>
    <section className="card table-card"><form className="admin-filter-bar" onSubmit={applySearch}><div className="search-box"><Search size={17} /><Input aria-label="搜索进度" placeholder={view === 'people' ? '搜索姓名或手机号' : '搜索互评组或负责人'} value={search} onChange={(e) => setSearch(e.target.value)} /></div><Input className="filter-company" aria-label="按公司筛选" placeholder="公司" value={company} onChange={(e) => { setCompany(e.target.value); setPage(1); }} /><select className="input select" aria-label="按完成状态筛选" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}><option value="">全部状态</option><option value="completed">全部完成</option><option value="in_progress">进行中</option><option value="not_started">未开始</option></select><Button type="submit" variant="secondary">查询</Button><div className="filter-spacer" /><label className="page-size-label">每页<select data-testid="page-size" className="input select" value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1); }}><option value={20}>20 {view === 'people' ? '人' : '组'}</option><option value={15}>15 {view === 'people' ? '人' : '组'}</option></select></label></form>
      {loading ? <Loading /> : error ? <ErrorState message={error} retry={() => setReload((value) => value + 1)} /> : data.items.length === 0 ? <Empty title="暂无匹配的进度数据" /> : <><div className="table-scroll"><table className="data-table"><thead><tr>{view === 'people' ? <><th>姓名</th><th>公司 / 部门</th></> : <><th>互评组 / 负责人</th><th>公司</th></>}<th>已提交</th><th>草稿</th><th>未开始</th><th>总数</th><th>完成率</th>{view === 'people' && <th><span className="sr-only">操作</span></th>}</tr></thead><tbody>{data.items.map((row, index) => {
        const groupName = row.groupName || row.department?.name || row.name;
        const groupPath = row.groupPath || row.department?.fullPath || row.departmentPath || '—';
        const leaders = row.leaders || row.department?.leaders || [];
        return <tr key={row.userId ?? row.groupId ?? row.id ?? index} data-testid={view === 'people' ? 'person-row' : undefined} className={view === 'people' ? 'clickable-row' : ''} onClick={() => view === 'people' && row.userId && void openUser(row.userId)}>
          <td><strong>{view === 'people' ? row.name : groupName}</strong>{view === 'people' ? row.phone && <small className="table-subline">{row.phone}</small> : <><small className="table-subline">{groupPath}</small><small className="table-subline">负责人：{leaders.map((leader) => leader.name).join('、') || '—'}</small></>}</td><td>{view === 'people' ? <><span>{row.company}</span><small className="table-subline">{row.departmentPath || row.departmentName}</small></> : row.company}</td><td><span className="number-green">{row.submitted}</span></td><td><span className="number-amber">{row.draft}</span></td><td>{row.notStarted}</td><td>{row.total}</td><td><div className="table-progress"><div className="progress-track"><span style={{ width: `${Math.min(100, row.completionRate)}%` }} /></div><strong>{Math.round(row.completionRate)}%</strong></div></td>{view === 'people' && <td><div className="row-actions">{period?.status === 'open' && row.submitted < row.total && <Button data-testid={`remind-${row.userId}`} size="sm" variant="secondary" loading={remindingId === row.userId} title={row.remindCount ? `已催办 ${row.remindCount} 次，最近一次 ${formatDate(row.lastRemindedAt)}` : '向该评价人发送催办提醒'} onClick={(event) => { event.stopPropagation(); void remind({ userId: row.userId, name: row.name }); }}><BellRing size={14} />催办</Button>}<button className="icon-btn" aria-label={`查看${row.name}的评价明细`} onClick={(event) => { event.stopPropagation(); if (row.userId) void openUser(row.userId); }}><ChevronRight size={18} /></button></div></td>}
        </tr>;
      })}</tbody></table></div><Pagination page={data.page} pageSize={data.pageSize} total={data.total} onPageChange={setPage} /></>}
    </section>
    <Drawer open={selectedUser !== null} onClose={() => setSelectedUser(null)} title={detail ? `${detail.user.name} · 人员评价任务` : '人员评价任务'}>{detailLoading ? <Loading /> : !detail ? <Empty /> : <><div className="drawer-user-summary"><div><strong>{detail.user.departmentPath}</strong><span>共 {detail.items.length} 项 · 已提交 {detail.items.filter((item) => item.status === 'submitted').length} 项</span></div>{period?.status === 'open' && detail.items.some((item) => item.status !== 'submitted') && <Button data-testid="remind-drawer" size="sm" variant="secondary" loading={remindingId === detail.user.id} onClick={() => void remind({ userId: detail.user.id, name: detail.user.name })}><BellRing size={14} />催办</Button>}</div><div className="drawer-task-list">{detail.items.map((task) => <article key={task.targetUserId}><div><strong>{task.person.name}<small> · {task.person.position}</small></strong><p>{task.person.departmentPath}</p><small>互评组：{task.group.fullPath}</small></div><div><StatusBadge status={task.status} />{task.status === 'submitted' && task.evaluationId && <Button size="sm" variant="ghost" onClick={() => { setReturnTask(task); setReason(''); }}><RotateCcw size={14} />退回</Button>}</div></article>)}</div></>}</Drawer>
    <Modal open={returnTask !== null} onClose={() => !returning && setReturnTask(null)} title="退回已提交评价" footer={<><Button variant="secondary" disabled={returning} onClick={() => setReturnTask(null)}>取消</Button><Button variant="danger" disabled={!reason.trim()} loading={returning} onClick={() => void returnEvaluation()}>确认退回</Button></>}><p>将对 <strong>{returnTask?.person.name}（{returnTask?.group.fullPath}）</strong> 的这份评价退回为草稿，评价人可重新修改并提交。</p><Field label="退回理由" required htmlFor="return-reason"><Textarea id="return-reason" rows={4} placeholder="请填写明确的退回原因，将展示给评价人" value={reason} onChange={(e) => setReason(e.target.value)} /></Field></Modal>
  </div>;
}
