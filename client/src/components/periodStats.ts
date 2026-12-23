import { createContext, useContext } from 'react';

export interface PeriodStatsStore {
  stats: string;
  setStats: (value: string) => void;
  /** 顶栏“所选周期”行里的切换器插槽，页面可通过 Portal 把周期下拉渲染进去 */
  stripSlot: HTMLElement | null;
  setStripSlot: (element: HTMLElement | null) => void;
}

export const PeriodStatsContext = createContext<PeriodStatsStore>({ stats: '', setStats: () => {}, stripSlot: null, setStripSlot: () => {} });

export function usePeriodStats() {
  return useContext(PeriodStatsContext);
}
