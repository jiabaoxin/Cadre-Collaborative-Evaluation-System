export type Role = 'admin' | 'evaluator' | 'visitor';
export type LevelKey = 'excellent' | 'good' | 'average' | 'poor';
export type PeriodStatus = 'draft' | 'open' | 'closed';
export type EvaluationStatus = 'not_started' | 'draft' | 'submitted';

export interface NotificationSettings { wecomNotificationsEnabled: boolean; wecomConfigured: boolean }

export const LEVELS: Array<{ key: LevelKey; label: string; defaultScore: number }> = [
  { key: 'excellent', label: '优秀', defaultScore: 3 },
  { key: 'good', label: '良好', defaultScore: 2 },
  { key: 'average', label: '一般', defaultScore: 1 },
  { key: 'poor', label: '较差', defaultScore: 0 },
];

export interface AuthUser {
  id: number;
  name: string;
  phone: string;
  role: Role;
  departmentId: number | null;
  departmentName: string | null;
  departmentPath: string | null;
  company: string | null;
  position: string | null;
  wecomUserId?: string | null;
}

export interface PersonnelGroup {
  id: number;
  name: string;
  description: string;
  isActive: boolean;
  memberIds: number[];
  memberCount: number;
}

export interface PeriodParticipant extends EvaluationPerson {
  phone: string;
  sortOrder: number;
}

export interface Leader {
  id: number;
  name: string;
  position: string;
}

export interface Department {
  id: number;
  name: string;
  company: string;
  fullPath: string;
  sortOrder: number;
  isActive: boolean;
  leaders: Leader[];
}

export interface Period {
  id: number;
  name: string;
  year: number;
  quarter: 1 | 2 | 3 | 4;
  startAt: string;
  endAt: string;
  status: PeriodStatus;
  allowSameDepartment: boolean;
  resultPublishedAt: string | null;
  scores: Record<LevelKey, number>;
  createdAt?: string;
  participantCount?: number;
  personnelGroups?: Array<{ id: number; name: string }>;
}

export interface EvaluationItem {
  id: number;
  code: string;
  title: string;
  shortTitle: string;
  prompt: string;
  sortOrder: number;
  anchors: Record<LevelKey, string>;
}

export interface EvaluationPerson {
  id: number;
  name: string;
  position: string;
  departmentId: number;
  departmentName: string;
  departmentPath: string;
  company: string;
  groupName: string;
  groupPath: string;
}

export interface EvaluationGroup {
  key: string;
  name: string;
  company: string;
  fullPath: string;
  leaders: Leader[];
}

export interface EvaluationTask {
  periodId: number;
  targetUserId: number;
  person: EvaluationPerson;
  group: EvaluationGroup;
  evaluationId: number | null;
  status: EvaluationStatus;
  totalScore: number | null;
  updatedAt: string | null;
}

export interface WorksheetRow extends EvaluationTask {
  scores: ScoreInput[];
  positive: string;
  improvement: string;
  suggestion: string;
  returnReason: string | null;
  submittedAt: string | null;
}

export interface WorksheetData {
  period: Period;
  items: EvaluationItem[];
  rows: WorksheetRow[];
}

export interface WorksheetSubmitResult {
  targetUserId: number;
  ok: boolean;
  error?: string;
}

export interface WorksheetSubmitResponse extends WorksheetData {
  results: WorksheetSubmitResult[];
}

export interface ScoreInput {
  itemCode: string;
  level: LevelKey | null;
  comment: string;
}

export interface EvaluationPayload {
  periodId: number;
  targetUserId: number;
  scores: ScoreInput[];
  reason: string;
  positive: string;
  improvement: string;
  suggestion: string;
}

export interface EvaluationScoreView extends ScoreInput {
  title: string;
  shortTitle: string;
  prompt: string;
  anchors: Record<LevelKey, string>;
  score: number | null;
}

export interface EvaluationView extends EvaluationPayload {
  id: number;
  status: Exclude<EvaluationStatus, 'not_started'>;
  evaluatorName: string;
  person: EvaluationPerson;
  group: EvaluationGroup;
  period: Period;
  scores: EvaluationScoreView[];
  totalScore: number;
  submittedAt: string | null;
  updatedAt: string;
  returnReason: string | null;
}

export interface DepartmentResultItem {
  itemCode: string;
  title: string;
  shortTitle: string;
  average: number;
  maxScore: number;
  comments?: string[];
}

export interface MyDepartmentResult {
  period: Period;
  scope: 'person' | 'department';
  group: EvaluationGroup;
  person?: EvaluationPerson;
  evaluationCount: number;
  averageTotal: number;
  maxTotal: number;
  items: DepartmentResultItem[];
}

export interface ApiErrorBody {
  error: string;
  fields?: Record<string, string>;
}

export function meaningfulLength(value: string): number {
  return Array.from(value.replace(/\s/g, '')).length;
}

export function formatScore(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}
