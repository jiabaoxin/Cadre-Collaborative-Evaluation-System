import { useCallback, useEffect, useMemo, useState } from 'react';
import { BarChart3, BellRing, ClipboardCheck, LogOut, Network, Settings, ShieldCheck } from 'lucide-react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import type { Period } from '@cadre/shared';
import { errorMessage, formatDate, request } from '../api';
import { useAuth } from '../auth';
import { PeriodStatsContext } from './periodStats';
import { AvailablePeriodsContext } from './PeriodSwitcher';
import { Button, StatusBadge, useToast } from './ui';

interface ReminderItem { id: number; periodId: number; periodName: string; endAt: string; remaining: number; createdAt: string }

export default function AppShell() {
  const { user, logout } = useAuth();
  const [periods, setPeriods] = useState<Period[]>([]);
  const [periodsLoading, setPeriodsLoading] = useState(true);
  const [periodsError, setPeriodsError] = useState('');
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [periodStats, setPeriodStats] = useState('');
  const [stripSlot, setStripSlot] = useState<HTMLElement | null>(null);
  const navigate = useNavigate(); const location = useLocation(); const toast = useToast();

  const loadPeriods = useCallback(async (showLoading = false) => {
    if (showLoading) setPeriodsLoading(true);
    try {
      const result = await request<{ items: Period[] }>('/api/periods');
      setPeriods(result.items || []);
      setPeriodsError('');
    } catch (err) {
      setPeriodsError(errorMessage(err));
    } finally {
      setPeriodsLoading(false);
    }
  }, []);
  const reloadPeriods = useCallback(() => { void loadPeriods(true); }, [loadPeriods]);

  useEffect(() => { void loadPeriods(); }, [location.pathname, location.search, user?.id, loadPeriods]);
  useEffect(() => {
    const timer = window.setInterval(() => void loadPeriods(), 30_000);
    const onFocus = () => void loadPeriods();
    const onVisibilityChange = () => { if (!document.hidden) void loadPeriods(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [loadPeriods]);

  const loadReminders = useCallback(async () => {
    if (!user || user.role !== 'evaluator') { setReminders([]); return; }
    try {
      const result = await request<{ items: ReminderItem[] }>('/api/reminders/mine');
      setReminders(result.items || []);
    } catch { /* 轮询失败不打断页面操作 */ }
  }, [user]);
  useEffect(() => {
    if (!user || user.role !== 'evaluator') { setReminders([]); return; }
    void loadReminders();
    const timer = window.setInterval(() => void loadReminders(), 30_000);
    const onFocus = () => void loadReminders();
    window.addEventListener('focus', onFocus);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, [user, loadReminders]);
  useEffect(() => { if (user?.role === 'evaluator') void loadReminders(); }, [location.pathname, location.search, user, loadReminders]);

  async function dismissReminder(id: number) {
    try { await request(`/api/reminders/${id}/read`, { method: 'POST' }); setReminders((items) => items.filter((item) => item.id !== id)); }
    catch (err) { toast(errorMessage(err), 'error'); }
  }

  const selectedPeriodId = Number(new URLSearchParams(location.search).get('periodId')) || null;
  const period = periods.find((item) => item.id === selectedPeriodId) || null;
  const periodSearch = selectedPeriodId ? `?periodId=${selectedPeriodId}` : '';
  const periodData = useMemo(() => ({ periods, loading: periodsLoading, error: periodsError, reload: reloadPeriods }), [periods, periodsLoading, periodsError, reloadPeriods]);

  async function signOut() {
    try { await logout(); navigate('/login?manual=1', { replace: true }); }
    catch { toast('退出失败，请重试', 'error'); }
  }
  const links = [
    { to: '/', label: '协同互评', icon: ClipboardCheck, end: true },
    { to: '/my-results', label: '我的结果', icon: BarChart3 },
    { to: '/profile', label: '个人设置', icon: Settings },
  ].filter((link) => user?.role !== 'admin' || link.to === '/profile');

  return <AvailablePeriodsContext.Provider value={periodData}><PeriodStatsContext.Provider value={{ stats: periodStats, setStats: setPeriodStats, stripSlot, setStripSlot }}><div className="app-shell">
    <header className="topbar"><div className="topbar-inner"><NavLink to={`/${periodSearch}`} className="app-brand"><span className="brand-mark"><Network size={22} /></span><span><strong>干部协同评价</strong><small>COLLABORATION REVIEW</small></span></NavLink><nav className="desktop-nav" aria-label="主导航">{links.map(({ to, label, icon: Icon, end }) => <NavLink key={to} to={`${to}${to === '/' ? periodSearch : ''}`} end={end}><Icon size={19} />{label}</NavLink>)}{user?.role === 'admin' && <NavLink to="/admin"><ShieldCheck size={19} />管理后台</NavLink>}</nav><div className="user-area"><div className="user-avatar">{user?.name.slice(0, 1)}</div><div className="user-meta"><strong>{user?.name}</strong><span>{user?.departmentName || user?.company || (user?.role === 'admin' ? '管理员' : '评价人')}</span></div><button className="icon-btn" data-testid="logout-button" onClick={() => void signOut()} title="退出登录" aria-label="退出登录"><LogOut size={21} /></button></div></div></header>
    {period && <div className="period-strip"><div><span className="period-dot" />所选周期：<span className="period-strip-slot" ref={setStripSlot} />{!stripSlot && <strong>{period.name}</strong>}<StatusBadge status={period.status} /><span className="period-deadline">截止 {formatDate(period.endAt)}</span>{periodStats && <span className="period-stats" data-testid="worksheet-stats">{periodStats}</span>}</div></div>}
    <main className="page-container">{reminders.length > 0 && <div className="reminder-stack">{reminders.map((reminder) => <div className="reminder-banner" role="alert" data-testid="reminder-banner" key={reminder.id}>
      <span className="reminder-icon"><BellRing size={20} /></span>
      <div className="reminder-copy"><strong>催办提醒 · {reminder.periodName}</strong><p>管理员提醒您：还有 {reminder.remaining} 项协同互评尚未提交，请于 {formatDate(reminder.endAt)} 前完成。</p></div>
      <div className="reminder-actions"><Button size="sm" onClick={() => navigate(`/?periodId=${reminder.periodId}`)}>立即填写</Button><Button size="sm" variant="secondary" onClick={() => void dismissReminder(reminder.id)}>知道了</Button></div>
    </div>)}</div>}<Outlet /></main>
    <nav className="mobile-nav" aria-label="移动端主导航">{links.map(({ to, label, icon: Icon, end }) => <NavLink key={to} to={`${to}${to === '/' ? periodSearch : ''}`} end={end}><Icon size={21} /><span>{label}</span></NavLink>)}</nav>
  </div></PeriodStatsContext.Provider></AvailablePeriodsContext.Provider>;
}
