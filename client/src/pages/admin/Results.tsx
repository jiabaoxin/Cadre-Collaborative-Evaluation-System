import { useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { ChevronRight, Download, Search } from 'lucide-react';
import type { Department, DepartmentResultItem, EvaluationGroup, EvaluationPerson, EvaluationView, LevelKey } from '@cadre/shared';
import { formatScore, LEVELS } from '@cadre/shared';
import { downloadFile, errorMessage, queryString, request } from '../../api';
import FiveDimensionRadar from '../../components/FiveDimensionRadar';
import { Button, Empty, ErrorState, Input, Loading, Modal, useToast } from '../../components/ui';
import { PeriodSelect, useAdmin } from './AdminShell';

interface ResultRow {
  person: EvaluationPerson;
  group: EvaluationGroup;
  evaluationCount: number;
  averageTotal: number;
  maxTotal: number;
  items: DepartmentResultItem[];
  distribution?: Record<LevelKey, number>;
}
interface PersonDetail extends ResultRow { evaluations: EvaluationView[] }
interface GroupDepartment extends Department { evaluationGroupPath?: string | null }

export default function Results() {
  const { periodId, period } = useAdmin();
  const [items, setItems] = useState<ResultRow[]>([]);
  const [departments, setDepartments] = useState<GroupDepartment[]>([]);
  const [company, setCompany] = useState(''); const [groupPath, setGroupPath] = useState(''); const [target, setTarget] = useState('');
  const [applied, setApplied] = useState({ company: '', groupPath: '', target: '' });
  const [loading, setLoading] = useState(true); const [error, setError] = useState(''); const [reload, setReload] = useState(0); const [exporting, setExporting] = useState(false);
  const [selected, setSelected] = useState<ResultRow | null>(null);
  const [detail, setDetail] = useState<PersonDetail | null>(null); const [detailLoading, setDetailLoading] = useState(false);
  const toast = useToast();

  useEffect(() => { request<{ items: GroupDepartment[] }>('/api/admin/departments').then((result) => setDepartments(result.items)).catch(() => undefined); }, []);
  useEffect(() => {
    if (!periodId) { setLoading(false); return; }
    let active = true; setLoading(true); setError('');
    request<{ items: ResultRow[] }>(`/api/admin/person-results${queryString({ periodId, ...applied })}`)
      .then((result) => { if (active) setItems(result.items); })
      .catch((err) => { if (active) setError(errorMessage(err)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [periodId, applied, reload]);

  const companies = useMemo(() => Array.from(new Set(departments.map((item) => item.company))), [departments]);
  const groups = useMemo(() => {
    const map = new Map<string, { path: string; name: string; company: string }>();
    departments.forEach((item) => {
      const path = item.evaluationGroupPath || item.fullPath;
      if (!map.has(path)) map.set(path, { path, name: path.split('/').pop() || item.name, company: item.company });
    });
    return Array.from(map.values());
  }, [departments]);

  function apply(event: FormEvent) { event.preventDefault(); setApplied({ company, groupPath, target: target.trim() }); }
  async function openDetail(row: ResultRow) {
    if (!periodId) return;
    setSelected(row); setDetail(null); setDetailLoading(true);
    try { setDetail(await request<PersonDetail>(`/api/admin/person-results/${row.person.id}${queryString({ periodId })}`)); }
    catch (err) { toast(errorMessage(err), 'error'); setSelected(null); }
    finally { setDetailLoading(false); }
  }
  async function exportResults() {
    if (!periodId) return; setExporting(true);
    try { await downloadFile(`/api/admin/results/export${queryString({ periodId })}`, `${period?.name || '评价结果'}.xlsx`); toast('导出文件已生成'); }
    catch (err) { toast(errorMessage(err), 'error'); }
    finally { setExporting(false); }
  }

  return <div className="admin-results"><section className="admin-page-title"><div><span className="eyebrow">RESULTS</span><h1>评价结果</h1><p>按人员查看各评价维度平均分、等级分布；点击姓名可查看雷达图和评分明细。</p></div><div className="title-actions"><Button data-testid="export-results" variant="secondary" loading={exporting} disabled={!periodId} onClick={() => void exportResults()}><Download size={17} />导出 Excel</Button><PeriodSelect /></div></section>
    <section className="card table-card"><form className="admin-filter-bar" onSubmit={apply}><select className="input select" aria-label="按公司筛选结果" value={company} onChange={(e) => setCompany(e.target.value)}><option value="">全部公司</option>{companies.map((name) => <option key={name}>{name}</option>)}</select><select className="input select" aria-label="按互评组筛选结果" value={groupPath} onChange={(e) => setGroupPath(e.target.value)}><option value="">全部互评组</option>{groups.filter((item) => !company || item.company === company).map((item) => <option value={item.path} key={item.path}>{item.name}</option>)}</select><div className="search-box"><Search size={17} /><Input aria-label="按互评人筛选" placeholder="互评人姓名或手机号" value={target} onChange={(e) => setTarget(e.target.value)} /></div><Button type="submit" variant="secondary">查询</Button></form>
      {loading ? <Loading /> : error ? <ErrorState message={error} retry={() => setReload((value) => value + 1)} /> : items.length === 0 ? <Empty title="暂无评价结果" description="当前周期或筛选条件下没有已提交的评价。" /> : <div className="table-scroll"><table className="data-table results-table"><thead><tr><th>互评人</th><th>有效份数</th>{items[0]?.items.map((dimension) => <th key={dimension.itemCode}>{dimension.shortTitle}</th>)}<th>总平均分</th><th>等级分布</th><th><span className="sr-only">详情</span></th></tr></thead><tbody>{items.map((row) => <tr key={row.person.id} data-testid="person-result-row" className="clickable-row" onClick={() => void openDetail(row)}><td><strong>{row.person.name}</strong></td><td>{row.evaluationCount}</td>{row.items.map((dimension) => <td className="numeric" key={dimension.itemCode}>{formatScore(dimension.average)}</td>)}<td><strong className="total-cell">{formatScore(row.averageTotal)}</strong></td><td><div className="distribution" aria-label="等级分布">{LEVELS.map((level) => <span key={level.key} title={`${level.label} ${row.distribution?.[level.key] ?? 0} 次`}><i className={`level-${level.key}`} />{row.distribution?.[level.key] ?? 0}</span>)}</div></td><td><button className="icon-btn" aria-label={`查看${row.person.name}评价详情`} onClick={(event) => { event.stopPropagation(); void openDetail(row); }}><ChevronRight size={18} /></button></td></tr>)}</tbody></table></div>}
    </section>

    <Modal open={selected !== null} onClose={() => setSelected(null)} title={selected ? `${selected.person.name} · 评价结果` : '评价结果'} extraWide>
      {detailLoading ? <Loading label="正在汇总个人评价…" /> : !detail ? <Empty /> : <div className="person-result-modal" data-testid="person-result-modal">
        <section className="person-result-overview">
          <div className="person-result-summary"><span>平均总分</span><strong>{formatScore(detail.averageTotal)}<small> / {formatScore(detail.maxTotal)}</small></strong><p>有效评价 {detail.evaluationCount} 份</p><small>{detail.person.position} · {detail.group.name}</small></div>
          <FiveDimensionRadar title={`${detail.person.name} · ${detail.items.length}维平均得分`} items={detail.items.map((item) => ({ itemCode: item.itemCode, title: item.title, shortTitle: item.shortTitle, value: item.average, maxScore: item.maxScore }))} />
        </section>
        <section className="person-score-matrix"><div className="section-heading small"><div><h3>评分明细</h3><p>每位评价人一行，数值为各评价项实际得分；总分按本周期评价项计算。</p></div></div><div className="table-scroll"><table className="data-table score-matrix-table"><thead><tr><th>{'评价人\\评价项'}</th>{detail.items.map((item) => <th key={item.itemCode} title={item.title}>{item.title}</th>)}<th>总分</th></tr></thead><tbody>{detail.evaluations.map((evaluation) => <tr key={evaluation.id}><td><strong>{evaluation.evaluatorName}</strong></td>{detail.items.map((item) => { const score = evaluation.scores.find((entry) => entry.itemCode === item.itemCode); const levelLabel = LEVELS.find((level) => level.key === score?.level)?.label || '未评价'; return <td className="numeric" key={item.itemCode} title={`${levelLabel} · ${score?.score ?? 0}分${score?.comment ? `\n${score.comment}` : ''}`}>{score?.score === null || score?.score === undefined ? '—' : formatScore(score.score)}</td>; })}<td className="numeric"><strong>{formatScore(evaluation.totalScore)}</strong></td></tr>)}</tbody></table></div></section>
      </div>}
    </Modal>
  </div>;
}
