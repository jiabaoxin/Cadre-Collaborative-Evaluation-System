import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { BarChart3, Building2, CalendarDays, ClipboardList, LayoutDashboard, ListChecks, ListPlus, LogOut, Menu, Network, ScrollText, X } from 'lucide-react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import type { Period } from '@cadre/shared';
import { request } from '../../api';
import { useAuth } from '../../auth';
import { useToast } from '../../components/ui';

interface AdminContextValue {
  period: Period | null;
  periodId: number | null;
  setPeriodId: (id: number) => void;
  periods: Period[];
  reloadPeriods: () => Promise<void>;
}
const AdminContext = createContext<AdminContextValue | null>(null);
export function useAdmin() {
  const value = useContext(AdminContext);
  if (!value) throw new Error('useAdmin 必须在 AdminShell 中使用');
  return value;
}

export function PeriodSelect() {
  const { periodId, periods, setPeriodId } = useAdmin();
  return <label className="period-select-wrap"><span className="period-select-label"><CalendarDays size={15} />评价周期</span><select className="input select period-select" aria-label="选择评价周期" value={periodId ?? ''} onChange={(e) => setPeriodId(Number(e.target.value))}>{periods.length === 0 && <option value="">暂无周期</option>}{periods.map((period) => <option value={period.id} key={period.id}>{period.name}</option>)}</select></label>;
}

export default function AdminShell() {
  const { user, logout } = useAuth();
  const [periods, setPeriods] = useState<Period[]>([]);
  const [periodId, setPeriodId] = useState<number | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const navigate = useNavigate(); const toast = useToast();
  const reloadPeriods = useCallback(async () => {
    try {
      const [result, current] = await Promise.all([request<{ items: Period[] }>('/api/admin/periods'), request<{ period: Period | null }>('/api/periods/current').catch(() => ({ period: null }))]);
      setPeriods(result.items || []);
      setPeriodId((selected) => selected && result.items.some((item) => item.id === selected) ? selected : current.period?.id ?? result.items[0]?.id ?? null);
    } catch { /* Individual pages expose request errors. */ }
  }, []);
  useEffect(() => { void reloadPeriods(); }, [reloadPeriods]);
  const period = periods.find((item) => item.id === periodId) || null;
  const value = useMemo(() => ({ period, periodId, setPeriodId, periods, reloadPeriods }), [period, periodId, periods, reloadPeriods]);
  async function signOut() { try { await logout(); navigate('/login?manual=1', { replace: true }); } catch { toast('退出失败，请重试', 'error'); } }
  const links = [
    { to: '/admin', label: '工作台', icon: LayoutDashboard, end: true },
    { to: '/admin/periods', label: '周期管理', icon: CalendarDays },
    { to: '/admin/evaluation-config', label: '评价项配置', icon: ListPlus },
    { to: '/admin/progress', label: '评价进度', icon: ListChecks },
    { to: '/admin/results', label: '评价结果', icon: BarChart3 },
    { to: '/admin/users', label: '人员管理', icon: ClipboardList },
    { to: '/admin/departments', label: '部门管理', icon: Building2 },
    { to: '/admin/audit-logs', label: '审计日志', icon: ScrollText },
  ];
  return <AdminContext.Provider value={value}><div className="admin-shell">
    <aside className={`admin-sidebar ${menuOpen ? 'is-open' : ''}`}><div className="admin-brand"><span className="brand-mark"><Network size={22} /></span><div><strong>干部协同评价</strong><small>管理后台</small></div><button className="icon-btn sidebar-close" onClick={() => setMenuOpen(false)} aria-label="关闭导航"><X size={20} /></button></div>
      <nav aria-label="管理后台导航">{links.map(({ to, label, icon: Icon, end }) => <NavLink key={to} to={to} end={end} onClick={() => setMenuOpen(false)}><Icon size={18} /><span>{label}</span></NavLink>)}</nav>
      <div className="sidebar-bottom"><div className="admin-user"><div className="user-avatar">{user?.name.slice(0, 1)}</div><div><strong>{user?.name}</strong><span>系统管理员</span></div><button className="icon-btn" data-testid="logout-button" onClick={() => void signOut()} aria-label="退出登录" title="退出登录"><LogOut size={18} /></button></div></div>
    </aside>
    {menuOpen && <button className="sidebar-scrim" aria-label="关闭导航" onClick={() => setMenuOpen(false)} />}
    <div className="admin-main"><header className="admin-topbar"><button className="icon-btn menu-trigger" onClick={() => setMenuOpen(true)} aria-label="打开导航"><Menu size={22} /></button><div><span>管理工作台</span><small>组织协同评价数据与管理</small></div></header><main className="admin-content"><Outlet /></main></div>
  </div></AdminContext.Provider>;
}

