import type { ReactNode } from 'react';
import { createBrowserRouter, Navigate, RouterProvider, useLocation } from 'react-router-dom';
import { useAuth } from './auth';
import AppShell from './components/AppShell';
import { Empty, Loading } from './components/ui';
import Login from './pages/Login';
import EvaluatorHome from './pages/EvaluatorHome';
import EvaluationForm from './pages/EvaluationForm';
import MyResults from './pages/MyResults';
import Profile from './pages/Profile';
import AdminShell from './pages/admin/AdminShell';
import Dashboard from './pages/admin/Dashboard';
import Progress from './pages/admin/Progress';
import Results from './pages/admin/Results';
import Users from './pages/admin/Users';
import Departments from './pages/admin/Departments';
import Periods from './pages/admin/Periods';
import EvaluationConfig from './pages/admin/EvaluationConfig';
import AuditLogs from './pages/admin/AuditLogs';
import NoEvaluationAccess from './pages/NoEvaluationAccess';

function Protected({ children, admin = false }: { children: ReactNode; admin?: boolean }) {
  const { user, loading } = useAuth(); const location = useLocation();
  if (loading) return <div className="full-page-loading"><Loading label="正在验证登录状态…" /></div>;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  if (admin && user.role !== 'admin') return <Navigate to="/" replace />;
  if (user.role === 'visitor') return <NoEvaluationAccess />;
  // 管理员只使用管理后台和个人设置，访问 / 等评价人页面时回到管理后台。
  const path = location.pathname.replace(/\/+$/, '') || '/';
  if (!admin && user.role === 'admin' && path !== '/profile') return <Navigate to="/admin" replace />;
  return children;
}

const router = createBrowserRouter([
  { path: '/login', element: <Login /> },
  { path: '/', element: <Protected><AppShell /></Protected>, children: [
    { index: true, element: <EvaluatorHome /> },
    { path: 'evaluations/:evaluationId', element: <EvaluationForm /> },
    { path: 'evaluate/:periodId/:targetUserId', element: <EvaluationForm /> },
    { path: 'my-results', element: <MyResults /> },
    { path: 'profile', element: <Profile /> },
  ] },
  { path: '/admin', element: <Protected admin><AdminShell /></Protected>, children: [
    { index: true, element: <Dashboard /> },
    { path: 'progress', element: <Progress /> },
    { path: 'results', element: <Results /> },
    { path: 'users', element: <Users /> },
    { path: 'departments', element: <Departments /> },
    { path: 'periods', element: <Periods /> },
    { path: 'evaluation-config', element: <EvaluationConfig /> },
    { path: 'audit-logs', element: <AuditLogs /> },
  ] },
  { path: '*', element: <div className="full-page-loading"><Empty title="页面不存在" description="请通过系统导航访问所需功能。" /></div> },
]);

export default function App() { return <RouterProvider router={router} />; }

