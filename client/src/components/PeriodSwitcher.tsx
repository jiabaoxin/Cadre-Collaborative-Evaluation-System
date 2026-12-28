import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import type { Period } from '@cadre/shared';
import { errorMessage, request } from '../api';

export interface AvailablePeriodsState {
  periods: Period[];
  loading: boolean;
  error: string;
  reload: () => void;
}

export const AvailablePeriodsContext = createContext<AvailablePeriodsState | null>(null);

export function useAvailablePeriods(): AvailablePeriodsState {
  const shared = useContext(AvailablePeriodsContext);
  const [periods, setPeriods] = useState<Period[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (shared) return;
    let active = true;
    setLoading(true); setError('');
    request<{ items: Period[] }>('/api/periods').then((result) => { if (active) setPeriods(result.items || []); })
      .catch((err) => { if (active) setError(errorMessage(err)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [reloadKey, shared]);

  const reload = useCallback(() => setReloadKey((value) => value + 1), []);
  if (shared) return shared;
  return { periods, loading, error, reload };
}

function timestamp(value: string | null): number {
  const time = value ? Date.parse(value) : 0;
  return Number.isFinite(time) ? time : 0;
}
export function defaultTaskPeriod(periods: Period[]): Period | null {
  const open = periods.filter((period) => period.status === 'open').sort((a, b) => timestamp(a.endAt) - timestamp(b.endAt));
  if (open[0]) return open[0];
  return periods.filter((period) => period.status === 'closed').sort((a, b) => timestamp(b.endAt) - timestamp(a.endAt))[0] || null;
}
export function defaultResultPeriod(periods: Period[]): Period | null {
  return periods.filter((period) => period.status === 'closed' && period.resultPublishedAt)
    .sort((a, b) => timestamp(b.resultPublishedAt) - timestamp(a.resultPublishedAt) || timestamp(b.endAt) - timestamp(a.endAt))[0] || defaultTaskPeriod(periods);
}

export default function PeriodSwitcher({ periods, value, onChange, testId = 'period-switcher', label = '选择评价周期', disabled = false }: {
  periods: Period[]; value: number | null; onChange: (periodId: number) => void; testId?: string; label?: string; disabled?: boolean;
}) {
  return <label className="period-switcher"><CalendarDays size={17} /><span className="sr-only">{label}</span><select className="input select" data-testid={testId} aria-label={label} value={value ?? ''} disabled={disabled || periods.length === 0} onChange={(event) => onChange(Number(event.target.value))}>
    {periods.length === 0 && <option value="">暂无可用周期</option>}
    {periods.map((period) => <option value={period.id} key={period.id}>{period.name} · {period.status === 'open' ? '进行中' : '已关闭'}</option>)}
  </select></label>;
}
