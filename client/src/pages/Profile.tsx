import { useState } from 'react';
import type { FormEvent } from 'react';
import { Building2, Eye, EyeOff, KeyRound, ShieldCheck, UserRound } from 'lucide-react';
import { errorMessage, jsonBody, request } from '../api';
import { useAuth } from '../auth';
import { Button, Field, Input, useToast } from '../components/ui';

export default function Profile() {
  const { user } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const toast = useToast();
  async function submit(event: FormEvent) {
    event.preventDefault(); setError('');
    if (newPassword.length < 8) { setError('新密码至少需要 8 位'); return; }
    if (newPassword !== confirmPassword) { setError('两次输入的新密码不一致'); return; }
    setLoading(true);
    try {
      await request('/api/me/password', { method: 'POST', body: jsonBody({ currentPassword, newPassword }) });
      setCurrentPassword(''); setNewPassword(''); setConfirmPassword(''); toast('密码修改成功');
    } catch (err) { setError(errorMessage(err)); }
    finally { setLoading(false); }
  }
  return <div className="profile-page"><section className="welcome-row"><div><span className="eyebrow">ACCOUNT</span><h1>个人设置</h1><p>查看个人信息并维护账号安全。</p></div></section><div className="profile-grid">
    <section className="card profile-card"><div className="section-heading"><div><h2>个人信息</h2><p>信息由管理员统一维护</p></div></div><div className="profile-identity"><div className="large-avatar">{user?.name.slice(0, 1)}</div><div><h3>{user?.name}</h3><span>{user?.role === 'admin' ? '系统管理员' : '协同评价人'}</span></div></div><dl className="info-list"><div><dt><UserRound size={16} />手机号码</dt><dd>{user?.phone}</dd></div><div><dt><Building2 size={16} />所属公司</dt><dd>{user?.company || '—'}</dd></div><div><dt><Building2 size={16} />所属部门</dt><dd>{user?.departmentPath || user?.departmentName || '—'}</dd></div><div><dt><ShieldCheck size={16} />岗位</dt><dd>{user?.position || '—'}</dd></div></dl></section>
    <section className="card password-card"><div className="section-heading"><div><h2>修改密码</h2><p>建议使用字母、数字与符号组合</p></div><KeyRound size={21} /></div><form onSubmit={(event) => void submit(event)}><Field label="当前密码" required htmlFor="current-password"><Input id="current-password" type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required /></Field><Field label="新密码" required hint="至少 8 位" htmlFor="new-password"><div className="password-wrap"><Input id="new-password" type={show ? 'text' : 'password'} autoComplete="new-password" minLength={8} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required /><button type="button" className="input-action" onClick={() => setShow((value) => !value)} aria-label={show ? '隐藏新密码' : '显示新密码'}>{show ? <EyeOff size={18} /> : <Eye size={18} />}</button></div></Field><Field label="确认新密码" required htmlFor="confirm-password"><Input id="confirm-password" type={show ? 'text' : 'password'} autoComplete="new-password" minLength={8} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} required /></Field>{error && <div className="form-error" role="alert">{error}</div>}<Button type="submit" loading={loading}>确认修改密码</Button></form></section>
  </div></div>;
}
