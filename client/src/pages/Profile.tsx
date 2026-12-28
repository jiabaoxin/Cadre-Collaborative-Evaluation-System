import { Building2, ShieldCheck, UserRound } from 'lucide-react';
import { useAuth } from '../auth';

export default function Profile() {
  const { user } = useAuth();
  return <div className="profile-page"><div className="profile-grid">
    <section className="card profile-card"><div className="section-heading"><div><h2>个人信息</h2><p>信息由管理员统一维护</p></div></div><div className="profile-identity"><div className="large-avatar">{user?.name.slice(0, 1)}</div><div><h3>{user?.name}</h3><span>{user?.role === 'admin' ? '系统管理员' : '协同评价人'}</span></div></div><dl className="info-list"><div><dt><UserRound size={16} />手机号码</dt><dd>{user?.phone}</dd></div><div><dt><Building2 size={16} />所属公司</dt><dd>{user?.company || '—'}</dd></div><div><dt><Building2 size={16} />所属部门</dt><dd>{user?.departmentPath || user?.departmentName || '—'}</dd></div><div><dt><ShieldCheck size={16} />岗位</dt><dd>{user?.position || '—'}</dd></div></dl></section>
  </div></div>;
}
