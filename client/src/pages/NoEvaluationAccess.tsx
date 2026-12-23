import { LogOut, Network, RefreshCw, ShieldCheck } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useState } from 'react';
import { useAuth } from '../auth';
import { Button } from '../components/ui';

export default function NoEvaluationAccess() {
  const { user, refresh, logout } = useAuth();
  const navigate = useNavigate();
  const [refreshing, setRefreshing] = useState(false);
  async function checkAccess() { setRefreshing(true); try { await refresh(); } finally { setRefreshing(false); } }
  async function signOut() { await logout(); navigate('/login?manual=1', { replace: true }); }
  return <main className="access-page"><section className="card access-card">
    <span className="brand-mark"><Network size={26} /></span>
    <p className="eyebrow">企业微信登录成功</p><h1>您好，{user?.name}</h1>
    <div className="access-message"><ShieldCheck size={28} /><h2>当前账号暂无评价权限</h2><p>只有已加入干部名单并被选入评价周期的人员，才可查看和填写相关评价。</p><p>如需参与，请联系管理员将您加入干部人员名单。</p></div>
    {user?.wecomUserId && <p className="form-note">您的企业微信成员账号：<strong>{user.wecomUserId}</strong></p>}
    <div className="access-actions"><Button loading={refreshing} onClick={() => void checkAccess()}><RefreshCw size={17} />刷新权限</Button><Button variant="secondary" data-testid="logout-button" onClick={() => void signOut()}><LogOut size={17} />退出登录</Button></div>
  </section></main>;
}
