import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowRight, Building2, CheckCircle2, Eye, EyeOff, KeyRound, LockKeyhole, MessageSquareText, Network, ShieldCheck, Smartphone } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { AuthUser } from '@cadre/shared';
import { request, jsonBody, errorMessage } from '../api';
import { useAuth } from '../auth';
import { Button, Field, Input } from '../components/ui';

export default function Login() {
  const [mode, setMode] = useState<'password' | 'code'>('password');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [demoCode, setDemoCode] = useState('');
  const [sent, setSent] = useState(false);
  const { user, setUser } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    if (user) navigate(user.role === 'admin' ? '/admin' : '/', { replace: true });
  }, [user, navigate]);
  useEffect(() => {
    if (countdown <= 0) return;
    const timer = window.setInterval(() => setCountdown((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [countdown]);

  const validPhone = () => {
    if (!/^1[3-9]\d{9}$/.test(phone)) { setError('请输入正确的 11 位手机号码'); return false; }
    return true;
  };

  async function finishLogin(url: string, body: object) {
    setError('');
    if (!validPhone()) return;
    if (mode === 'password' && !password) { setError('请输入登录密码'); return; }
    if (mode === 'code' && !/^\d{6}$/.test(code)) { setError('请输入 6 位数字验证码'); return; }
    setLoading(true);
    try {
      const result = await request<{ user: AuthUser }>(url, { method: 'POST', body: jsonBody(body) });
      setUser(result.user);
      const from = (location.state as { from?: string } | null)?.from;
      navigate(result.user.role === 'admin' ? (from?.startsWith('/admin') ? from : '/admin') : (from && !from.startsWith('/admin') ? from : '/'), { replace: true });
    } catch (err) { setError(errorMessage(err)); }
    finally { setLoading(false); }
  }

  async function sendCode() {
    setError(''); setDemoCode('');
    if (!validPhone()) return;
    setSending(true);
    try {
      const result = await request<{ demoCode?: string; retryAfter?: number; message?: string }>('/api/auth/code/send', { method: 'POST', body: jsonBody({ phone }) });
      setCountdown(result.retryAfter || 60); setSent(true);
      if (result.demoCode) setDemoCode(result.demoCode);
    } catch (err) { setError(errorMessage(err)); }
    finally { setSending(false); }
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
        <div className="login-heading"><span className="eyebrow">WELCOME BACK</span><h2>欢迎登录</h2><p>使用手机号进入您的协同评价工作台</p></div>
        <div className="login-tabs" role="tablist" aria-label="登录方式">
          <button role="tab" aria-selected={mode === 'password'} className={mode === 'password' ? 'active' : ''} onClick={() => { setMode('password'); setError(''); }}><LockKeyhole size={17} />密码登录</button>
          <button role="tab" aria-selected={mode === 'code'} className={mode === 'code' ? 'active' : ''} onClick={() => { setMode('code'); setError(''); }}><MessageSquareText size={17} />验证码登录</button>
        </div>
        <form onSubmit={(event: FormEvent) => { event.preventDefault(); void finishLogin(mode === 'password' ? '/api/auth/login/password' : '/api/auth/login/code', mode === 'password' ? { phone, password } : { phone, code }); }} noValidate>
          <Field label="手机号码" htmlFor="login-phone"><div className="input-with-icon"><Smartphone size={18} /><Input id="login-phone" data-testid="phone-input" type="tel" inputMode="numeric" autoComplete="username" maxLength={11} placeholder="请输入 11 位手机号" value={phone} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ''))} /></div></Field>
          {mode === 'password' ? <Field label="登录密码" htmlFor="login-password"><div className="input-with-icon"><KeyRound size={18} /><Input id="login-password" data-testid="password-input" type={showPassword ? 'text' : 'password'} autoComplete="current-password" placeholder="请输入登录密码" value={password} onChange={(e) => setPassword(e.target.value)} /><button className="input-action" type="button" onClick={() => setShowPassword((value) => !value)} aria-label={showPassword ? '隐藏密码' : '显示密码'} title={showPassword ? '隐藏密码' : '显示密码'}>{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button></div></Field> : <>
            <Field label="短信验证码" htmlFor="login-code"><div className="code-input-row"><div className="input-with-icon"><MessageSquareText size={18} /><Input id="login-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6 位验证码" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></div><Button type="button" variant="secondary" loading={sending} disabled={countdown > 0} onClick={() => void sendCode()}>{countdown > 0 ? `${countdown}s 后重发` : sent ? '重新获取' : '获取验证码'}</Button></div></Field>
            {demoCode && <div className="demo-code"><div><strong>演示模式</strong><span>本次验证码：<b>{demoCode}</b>（5 分钟内有效）</span></div><button type="button" onClick={() => setCode(demoCode)}>一键填入</button></div>}
            {sent && !demoCode && <p className="form-note">验证码已发送，请注意查收短信。</p>}
          </>}
          {error && <div className="form-error" role="alert">{error}</div>}
          <Button className="login-submit" data-testid={mode === 'password' ? 'password-login-submit' : 'code-login-submit'} type="submit" loading={loading}>登录系统{!loading && <ArrowRight size={18} />}</Button>
        </form>
        <p className="login-help">登录即表示您同意仅将评价内容用于组织协同改进</p>
      </div>
      <footer className="login-copyright">干部协同评价系统 · 企业内部使用</footer>
    </section>
  </main>;
}
