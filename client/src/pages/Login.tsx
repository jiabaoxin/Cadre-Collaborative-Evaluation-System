import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowRight, Building2, CheckCircle2, Eye, EyeOff, KeyRound, LockKeyhole, Network, QrCode, ShieldCheck, Smartphone } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { AuthUser } from '@cadre/shared';
import { request, jsonBody, errorMessage } from '../api';
import { useAuth } from '../auth';
import { Button, Field, Input } from '../components/ui';

export default function Login() {
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [wecom, setWecom] = useState({ enabled: false, inWecom: false });
  const [manualLogout] = useState(() => {
    try { return window.sessionStorage.getItem('cadre.manualLogout') === '1'; } catch { return false; }
  });
  const { user, setUser, loading: authLoading } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (authLoading) return;
    let active = true;
    const params = new URLSearchParams(location.search);
    const wecomError = params.get('wecomError');
    if (wecomError) setError(wecomError.slice(0, 300));
    request<typeof wecom>('/api/auth/wecom/config').then((config) => {
      if (!active) return;
      setWecom(config);
      try { window.sessionStorage.removeItem('cadre.manualLogout'); } catch { /* Storage is optional. */ }
      if (config.enabled && config.inWecom && !user && !wecomError && !manualLogout && params.get('manual') !== '1') {
        const from = (location.state as { from?: string } | null)?.from || '/';
        window.location.replace(`/api/auth/wecom/start?mode=oauth&returnTo=${encodeURIComponent(from)}`);
      }
    }).catch(() => { /* Existing password login remains available if configuration cannot be loaded. */ });
    return () => { active = false; };
  }, [user, authLoading, location.search, location.state, manualLogout]);

  useEffect(() => {
    if (user) navigate(user.role === 'admin' ? '/admin' : '/', { replace: true });
  }, [user, navigate]);

  async function login(event?: FormEvent) {
    event?.preventDefault();
    setError('');
    if (!/^1[3-9]\d{9}$/.test(phone)) { setError('请输入正确的 11 位手机号码'); return; }
    if (!password) { setError('请输入登录密码'); return; }
    setLoading(true);
    try {
      const result = await request<{ user: AuthUser; returnTo?: string }>('/api/auth/login/password', { method: 'POST', body: jsonBody({ phone, password }) });
      setUser(result.user);
      const from = result.returnTo || (location.state as { from?: string } | null)?.from;
      navigate(result.user.role === 'admin' ? (from?.startsWith('/admin') ? from : '/admin') : (from && !from.startsWith('/admin') ? from : '/'), { replace: true });
    } catch (err) { setError(errorMessage(err)); }
    finally { setLoading(false); }
  }

  return <main className="login-page">
    <section className="login-brand" aria-label="系统介绍">
      <div className="brand-mark large"><Network size={30} /></div>
      <div className="brand-kicker">CADRE COLLABORATION</div>
      <h1>让协同被看见<br />让改进有方向</h1>
      <p className="brand-intro">干部协同评价系统，以真实协作反馈连接团队，让每一次互评都成为组织向前的力量。</p>
      <div className="brand-values">
        <div><span><CheckCircle2 size={20} /></span><section><h3>聚焦真实协同</h3><p>五个维度，清晰行为锚点</p></section></div>
        <div><span><ShieldCheck size={20} /></span><section><h3>结果安全可信</h3><p>匿名汇总，严格权限隔离</p></section></div>
        <div><span><Building2 size={20} /></span><section><h3>驱动组织成长</h3><p>看见优势，也看见改进空间</p></section></div>
      </div>
      <div className="brand-footer">高效协同 · 客观评价 · 持续改进</div>
    </section>
    <section className="login-panel">
      <div className="login-card">
        <div className="mobile-brand"><span className="brand-mark"><Network size={23} /></span><strong>干部协同评价系统</strong></div>
        <div className="login-heading"><span className="eyebrow">WELCOME BACK</span><h2>欢迎登录</h2><p>{wecom.enabled ? '使用手机号或企业微信进入协同评价工作台' : '使用手机号和密码进入您的协同评价工作台'}</p></div>
        <form onSubmit={(event) => void login(event)} noValidate>
          <Field label="手机号码" htmlFor="login-phone"><div className="input-with-icon"><Smartphone size={18} /><Input id="login-phone" data-testid="phone-input" type="tel" inputMode="numeric" autoComplete="username" maxLength={11} placeholder="请输入 11 位手机号" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))} /></div></Field>
          <Field label="登录密码" htmlFor="login-password"><div className="input-with-icon"><KeyRound size={18} /><Input id="login-password" data-testid="password-input" type={showPassword ? 'text' : 'password'} autoComplete="current-password" placeholder="请输入登录密码" value={password} onChange={(e) => setPassword(e.target.value)} /><button className="input-action" type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? '隐藏密码' : '显示密码'} title={showPassword ? '隐藏密码' : '显示密码'}>{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button></div></Field>
          {error && <div className="form-error" role="alert">{error}</div>}
          <Button className="login-submit" data-testid="password-login-submit" type="submit" loading={loading}><LockKeyhole size={17} />登录系统{!loading && <ArrowRight size={18} />}</Button>
        </form>
        {wecom.enabled && <div className="wecom-login-section"><span>或使用企业微信</span><Button type="button" variant="secondary" className="wecom-login" data-testid="wecom-login" onClick={() => {
          const from = (location.state as { from?: string } | null)?.from || '/';
          window.location.assign(`/api/auth/wecom/start?mode=${wecom.inWecom ? 'oauth' : 'qr'}&returnTo=${encodeURIComponent(from)}`);
        }}><QrCode size={18} />{wecom.inWecom ? '企业微信一键登录' : '企业微信扫码登录'}</Button></div>}
        <p className="login-help">登录即表示您同意仅将评价内容用于组织协同改进</p>
      </div>
      <footer className="login-copyright">干部协同评价系统 · 企业内部使用</footer>
    </section>
  </main>;
}
