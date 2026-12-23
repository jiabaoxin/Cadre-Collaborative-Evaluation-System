import { useCallback, useEffect, useState } from 'react';
import { BellRing } from 'lucide-react';
import type { NotificationSettings } from '@cadre/shared';
import { errorMessage, jsonBody, request } from '../../api';
import { ErrorState, useToast } from '../../components/ui';

export default function NotificationSettingsPanel({ onChange }: { onChange: (value: NotificationSettings) => void }) {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [loading, setLoading] = useState(true); const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  const toast = useToast();
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try { const value = await request<NotificationSettings>('/api/admin/settings/notifications'); setSettings(value); onChange(value); }
    catch (err) { setError(errorMessage(err)); } finally { setLoading(false); }
  }, [onChange]);
  useEffect(() => { void load(); }, [load]);
  async function toggle() {
    if (!settings || saving) return;
    setSaving(true);
    try {
      const value = await request<NotificationSettings>('/api/admin/settings/notifications', { method: 'PUT', body: jsonBody({ wecomNotificationsEnabled: !settings.wecomNotificationsEnabled }) });
      setSettings(value); onChange(value); toast(value.wecomNotificationsEnabled ? '企业微信通知已开启' : '企业微信通知已关闭，站内催办仍可使用');
    } catch (err) { toast(errorMessage(err), 'error'); } finally { setSaving(false); }
  }
  const enabled = Boolean(settings?.wecomNotificationsEnabled);
  return <section className="card notification-settings" aria-label="企业微信通知设置"><div className="notification-settings-copy"><h2><BellRing size={20} />企业微信通知</h2>
    <p>开启后，在周期开启和手动催办时发送企业微信应用消息。关闭后仍可使用站内催办。</p>
    <small>修改后立即保存，重新开启不会自动补发旧通知。</small>
    {settings && !settings.wecomConfigured && <p className="form-note">企业微信应用尚未启用，启用应用后才能发送消息。</p>}
    {error && <ErrorState message={error} retry={() => void load()} />}</div>
    <button type="button" role="switch" aria-label="企业微信通知" aria-checked={enabled} disabled={loading || saving || !settings}
      className={`notification-toggle${enabled ? ' enabled' : ''}`} data-testid="wecom-notification-switch" onClick={() => void toggle()}>
      <span className="notification-toggle-track" aria-hidden="true"><span /></span><span>{loading ? '加载中' : saving ? '保存中' : enabled ? '已开启' : '已关闭'}</span>
    </button></section>;
}
