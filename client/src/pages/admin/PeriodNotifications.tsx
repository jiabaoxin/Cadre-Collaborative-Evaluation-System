import { useCallback, useEffect, useState } from 'react';
import { BellRing, RefreshCw } from 'lucide-react';
import type { Period } from '@cadre/shared';
import { errorMessage, request } from '../../api';
import { Button, Empty, ErrorState, Loading, Modal, useToast } from '../../components/ui';

export interface NotificationStats { total: number; sent: number; pending: number; failed: number; unbound: number; disabled: number; cancelled: number }
interface Notice { id: number; name: string; status: string; attempts: number; error: string; sentAt: string | null }
const labels: Record<string, string> = { pending: '待发送', sending: '发送中', sent: '已发送', failed: '发送失败', unbound: '待匹配账号', disabled: '未启用企业微信', cancelled: '已取消' };

export default function PeriodNotifications({ period, onClose }: { period: Period | null; onClose: () => void }) {
  const [data, setData] = useState<{ summary: NotificationStats; items: Notice[]; notificationsEnabled: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState('');
  const toast = useToast();
  const load = useCallback(async () => {
    if (!period) return;
    setLoading(true); setError('');
    try { setData(await request(`/api/admin/periods/${period.id}/notifications`)); }
    catch (err) { setError(errorMessage(err)); } finally { setLoading(false); }
  }, [period]);
  useEffect(() => { setData(null); void load(); }, [load]);
  async function retry() {
    if (!period) return; setRetrying(true);
    try {
      const result = await request<{ notifications: NotificationStats }>(`/api/admin/periods/${period.id}/notifications/retry`, { method: 'POST' });
      toast(`已发送 ${result.notifications.sent} 人，未送达 ${result.notifications.failed + result.notifications.unbound + result.notifications.disabled} 人`, 'info');
      await load();
    } catch (err) { toast(errorMessage(err), 'error'); } finally { setRetrying(false); }
  }
  const failures = data ? data.summary.failed + data.summary.unbound + data.summary.disabled : 0;
  return <Modal open={period !== null} onClose={onClose} wide title={`应用消息通知 · ${period?.name || ''}`} footer={<><Button variant="secondary" onClick={onClose}>关闭</Button><Button variant="secondary" disabled={loading} onClick={() => void load()}><RefreshCw size={15} />刷新</Button>{period?.status === 'open' && data?.notificationsEnabled && failures > 0 && <Button loading={retrying} data-testid="retry-period-notifications" onClick={() => void retry()}><BellRing size={15} />重试未送达通知</Button>}</>}>
    {loading ? <Loading /> : error ? <ErrorState message={error} retry={() => void load()} /> : !data?.items.length ? <Empty title="暂无通知记录" /> : <>
      {!data.notificationsEnabled && <p className="form-note">企业微信通知开关已关闭，可在“周期与评分”中手动开启。</p>}
      <p className="notice-summary">已发送 <strong>{data.summary.sent}</strong> 人 · 待发送 {data.summary.pending} 人 · 未送达 {failures} 人{data.summary.cancelled > 0 && ` · 已取消 ${data.summary.cancelled} 人`}</p>
      <div className="table-scroll"><table className="data-table"><thead><tr><th>人员</th><th>发送状态</th><th>说明</th></tr></thead><tbody>{data.items.map((item) => <tr key={item.id}><td><strong>{item.name}</strong></td><td><span className={`notice-status ${item.status === 'sent' ? 'sent' : item.status === 'pending' || item.status === 'sending' ? 'pending' : 'other'}`}>{labels[item.status] || item.status}</span></td><td>{item.error || (item.sentAt ? new Date(item.sentAt).toLocaleString('zh-CN') : '等待发送')}<small className="table-subline">已尝试 {item.attempts} 次</small></td></tr>)}</tbody></table></div>
      <p className="form-note">通知只发送给本期名单中的成员。未匹配到账号时，可检查手机号或在人员管理中设置企业微信成员账号，再重试。</p>
    </>}
  </Modal>;
}
