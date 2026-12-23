import { createContext, useContext } from 'react';

export interface PeriodStatsStore {
  stats: string;
  setStats: (value: string) => void;
}

export const PeriodStatsContext = createContext<PeriodStatsStore>({ stats: '', setStats: () => {} });

export function usePeriodStats() {
  return useContext(PeriodStatsContext);
}
