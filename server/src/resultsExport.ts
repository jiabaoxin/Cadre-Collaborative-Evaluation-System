import type { DatabaseSync } from 'node:sqlite';
import ExcelJS from 'exceljs';
import { LEVELS } from '@cadre/shared';
import type { LevelKey, Period } from '@cadre/shared';
import { periodItems, rounded } from './domain.js';

/**
 * 《干部协同互评汇总表》导出：
 * 评价明细、个人汇总、部门汇总、评价人汇总、评价人矩阵五个工作表。
 */

// 评价明细中标准评价项的展示名；管理员自定义的评价项回退为评价项简称。
const DETAIL_ITEM_LABELS: Record<string, string> = {
  response: '协同需求响应',
  closure: '承诺事项闭环',
  information: '信息同步真实完整',
  dispute: '争议处理与大局意识',
  management: '内部管理传导',
};
// 个人汇总中的维度均分列名。
const PERSON_AVERAGE_LABELS: Record<string, string> = {
  response: '响应及时均分',
  closure: '承诺闭环均分',
  information: '信息同步均分',
  dispute: '争议处理均分',
  management: '内部管理均分',
};
// 部门汇总中的维度均分列名（沿用汇总表模板的列名）。
const DEPARTMENT_AVERAGE_LABELS: Record<string, string> = {
  response: '响应及时均分',
  closure: '闭环均分',
  information: '信息同步均分',
  dispute: '争议处理均分',
  management: '内部管理均分',
};

const HEADER_FILL = 'FFC0C0C0';
const HEADER_FONT: Partial<ExcelJS.Font> = { name: '宋体', size: 14, bold: true };
const BORDER_SIDES: Partial<ExcelJS.Borders> = {
  top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' },
};

interface DirectoryUser {
  id: number;
  name: string;
  position: string;
  role: string;
  isActive: boolean;
  departmentId: number | null;
  departmentPath: string;
  groupPath: string;
  sortOrder: number;
  departmentActive: boolean;
}

interface ScoreDetail {
  level: LevelKey | null;
  score: number | null;
  comment: string;
}

interface SubmittedEvaluation {
  id: number;
  evaluatorId: number;
  targetUserId: number;
  targetPath: string;
  positive: string;
  improvement: string;
  suggestion: string;
  submittedAt: string;
  scores: Map<string, ScoreDetail>;
  total: number;
}

interface PersonStats {
  expected: number;
  received: number;
  total: number;
  itemSums: number[];
  average: number | null;
  itemAverages: Array<number | null>;
}

function blank(value: string): string | null {
  return value === '' ? null : value;
}

/** 将数据库中的 ISO UTC 时间转换为北京时间 YYYY-MM-DD HH:mm:ss。 */
function formatDateTime(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const local = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${local.getUTCFullYear()}-${pad(local.getUTCMonth() + 1)}-${pad(local.getUTCDate())} `
    + `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}:${pad(local.getUTCSeconds())}`;
}

function styleHeaderCell(cell: ExcelJS.Cell): void {
  cell.font = { ...HEADER_FONT };
  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
  cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  cell.border = { ...BORDER_SIDES };
}

function addHeaderRow(sheet: ExcelJS.Worksheet, headers: string[], widths: number[], height: number): void {
  const row = sheet.addRow(headers);
  row.height = height;
  headers.forEach((_, index) => {
    const column = sheet.getColumn(index + 1);
    column.width = widths[index] ?? 17.29;
    styleHeaderCell(row.getCell(index + 1));
  });
}

function styleDataCells(sheet: ExcelJS.Worksheet, columnCount: number, fontSize: number, verticalCenter: boolean): void {
  for (let rowIndex = 2; rowIndex <= sheet.rowCount; rowIndex += 1) {
    const row = sheet.getRow(rowIndex);
    for (let columnIndex = 1; columnIndex <= columnCount; columnIndex += 1) {
      const cell = row.getCell(columnIndex);
      cell.font = { name: 'Calibri', size: fontSize };
      cell.alignment = {
        horizontal: 'center', wrapText: false,
        ...(verticalCenter ? { vertical: 'middle' as const } : {}),
      };
    }
  }
}

function levelLabel(level: LevelKey | null): string {
  if (!level) return '';
  return LEVELS.find((entry) => entry.key === level)?.label ?? '';
}

export function buildResultsWorkbook(db: DatabaseSync, period: Period): { workbook: ExcelJS.Workbook; evaluationCount: number } {
  const items = periodItems(db, period.id);
  const maxTotal = period.scores.excellent * items.length;

  const directoryRows = db.prepare(`SELECT user_id AS id,name,position,'evaluator' AS role,1 AS is_active,department_id,
      department_path,sort_order,1 AS department_active,group_path
    FROM period_participants WHERE period_id=? ORDER BY sort_order,department_id,user_id`)
    .all(period.id) as unknown as Array<Record<string, unknown>>;
  const directory = new Map<number, DirectoryUser>();
  for (const row of directoryRows) {
    directory.set(Number(row.id), {
      id: Number(row.id), name: String(row.name), position: row.position == null ? '' : String(row.position),
      role: String(row.role), isActive: Boolean(row.is_active),
      departmentId: row.department_id == null ? null : Number(row.department_id),
      departmentPath: row.department_path == null ? '' : String(row.department_path),
      groupPath: row.group_path == null ? '' : String(row.group_path),
      sortOrder: row.sort_order == null ? 0 : Number(row.sort_order),
      departmentActive: Boolean(row.department_active),
    });
  }
  // 评价人：在职且所属部门启用的评价人（与评价任务口径一致）。
  const activeEvaluators = [...directory.values()].filter((user) =>
    user.role === 'evaluator' && user.isActive && user.departmentId != null && user.departmentActive);

  const evaluationRows = db.prepare(`SELECT id, evaluator_id, target_user_id, target_path, target_group_path,
      positive, improvement, suggestion, submitted_at
    FROM evaluations WHERE period_id = ? AND status = 'submitted' AND target_user_id IS NOT NULL ORDER BY id`)
    .all(period.id) as unknown as Array<Record<string, unknown>>;
  const evaluations: SubmittedEvaluation[] = evaluationRows.map((row) => ({
    id: Number(row.id), evaluatorId: Number(row.evaluator_id), targetUserId: Number(row.target_user_id),
    targetPath: row.target_path == null ? '' : String(row.target_path),
    positive: row.positive == null ? '' : String(row.positive),
    improvement: row.improvement == null ? '' : String(row.improvement),
    suggestion: row.suggestion == null ? '' : String(row.suggestion),
    submittedAt: row.submitted_at == null ? '' : String(row.submitted_at),
    scores: new Map<string, ScoreDetail>(), total: 0,
  }));
  const evaluationById = new Map(evaluations.map((evaluation) => [evaluation.id, evaluation]));
  const scoreRows = db.prepare(`SELECT s.evaluation_id, s.item_code, s.level, s.score, s.comment
    FROM evaluation_scores s JOIN evaluations e ON e.id = s.evaluation_id
    WHERE e.period_id = ? AND e.status = 'submitted'`).all(period.id) as unknown as Array<Record<string, unknown>>;
  for (const row of scoreRows) {
    const evaluation = evaluationById.get(Number(row.evaluation_id));
    if (!evaluation) continue;
    const level = row.level == null ? null : String(row.level) as LevelKey;
    const score = row.score == null ? null : Number(row.score);
    evaluation.scores.set(String(row.item_code), {
      level, score, comment: row.comment == null ? '' : String(row.comment),
    });
    evaluation.total += score ?? 0;
  }
  for (const evaluation of evaluations) evaluation.total = rounded(evaluation.total);

  // 被评价人：全部在职评价人；若历史评价指向已停用人员，也纳入个人汇总以免遗漏实收数据。
  const personIds = new Set(activeEvaluators.map((user) => user.id));
  const groupFallback = new Map<number, string>();
  for (const row of evaluationRows) {
    personIds.add(Number(row.target_user_id));
    if (!groupFallback.has(Number(row.target_user_id))) groupFallback.set(Number(row.target_user_id), String(row.target_group_path ?? ''));
  }
  const persons = [...directory.values()].filter((user) => personIds.has(user.id))
    .map((user) => ({ ...user, groupPath: user.groupPath || groupFallback.get(user.id) || '' }));

  const evaluationByPair = new Map<string, SubmittedEvaluation>();
  const evaluationsByEvaluator = new Map<number, SubmittedEvaluation[]>();
  const evaluationsByTarget = new Map<number, SubmittedEvaluation[]>();
  for (const evaluation of evaluations) {
    evaluationByPair.set(`${evaluation.evaluatorId}:${evaluation.targetUserId}`, evaluation);
    const byEvaluator = evaluationsByEvaluator.get(evaluation.evaluatorId) ?? [];
    byEvaluator.push(evaluation); evaluationsByEvaluator.set(evaluation.evaluatorId, byEvaluator);
    const byTarget = evaluationsByTarget.get(evaluation.targetUserId) ?? [];
    byTarget.push(evaluation); evaluationsByTarget.set(evaluation.targetUserId, byTarget);
  }

  const personStats = new Map<number, PersonStats>();
  for (const person of persons) {
    const expected = period.allowSameDepartment
      ? activeEvaluators.filter((evaluator) => evaluator.id !== person.id).length
      : activeEvaluators.filter((evaluator) => evaluator.groupPath !== person.groupPath).length;
    const received = evaluationsByTarget.get(person.id) ?? [];
    const itemSums = items.map((item) => received.reduce((sum, evaluation) => sum + (evaluation.scores.get(item.code)?.score ?? 0), 0));
    const total = rounded(received.reduce((sum, evaluation) => sum + evaluation.total, 0));
    personStats.set(person.id, {
      expected, received: received.length, total, itemSums,
      average: received.length ? rounded(total / received.length) : null,
      itemAverages: itemSums.map((sum) => received.length ? rounded(sum / received.length) : null),
    });
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = '干部协同评价系统';
  workbook.created = new Date();

  // 1. 评价明细
  const detail = workbook.addWorksheet('评价明细');
  const detailItemLabels = items.map((item) => DETAIL_ITEM_LABELS[item.code] ?? item.shortTitle);
  const detailHeaders = ['序号', '评价周期', '评价人部门', '评价人姓名', '被评价部门', '被评价负责人', '被评价人职务',
    ...detailItemLabels.flatMap((label) => [`${label}-等级`, `${label}-得分`, `${label}-具体事项`]),
    `单表合计(0-${maxTotal})`, '值得肯定的协同表现', '需要改进的问题', '建议(含是否需要公司协调)', '提交时间'];
  const detailWidths = [17.29, 17.29, 17.29, 17.29, 17.29, 17.29, 17.29,
    ...items.flatMap(() => [17.29, 17.29, 29.29]), 17.29, 39.29, 39.29, 39.29, 17.29];
  addHeaderRow(detail, detailHeaders, detailWidths, 35);

  const evaluatorOrder = new Map(activeEvaluators.map((evaluator, index) => [evaluator.id, index]));
  const personOrder = new Map(persons.map((person, index) => [person.id, index]));
  const sortedEvaluations = [...evaluations].sort((left, right) =>
    (evaluatorOrder.get(left.evaluatorId) ?? Number.MAX_SAFE_INTEGER) - (evaluatorOrder.get(right.evaluatorId) ?? Number.MAX_SAFE_INTEGER)
    || (personOrder.get(left.targetUserId) ?? Number.MAX_SAFE_INTEGER) - (personOrder.get(right.targetUserId) ?? Number.MAX_SAFE_INTEGER)
    || left.id - right.id);
  sortedEvaluations.forEach((evaluation, index) => {
    const evaluator = directory.get(evaluation.evaluatorId);
    const target = directory.get(evaluation.targetUserId);
    const row = detail.addRow([
      index + 1, period.name, blank(evaluator?.departmentPath ?? ''), blank(evaluator?.name ?? ''),
      blank(evaluation.targetPath || target?.departmentPath || ''), blank(target?.name ?? ''), blank(target?.position ?? ''),
      ...items.flatMap((item) => {
        const score = evaluation.scores.get(item.code);
        return [blank(levelLabel(score?.level ?? null)), score?.score ?? null, blank(score?.comment ?? '')];
      }),
      evaluation.total, blank(evaluation.positive), blank(evaluation.improvement), blank(evaluation.suggestion),
      blank(formatDateTime(evaluation.submittedAt)),
    ]);
    row.height = 14.5;
  });
  styleDataCells(detail, detailHeaders.length, 11, true);

  // 2. 个人汇总
  const personSheet = workbook.addWorksheet('个人汇总');
  const personHeaders = ['被评价部门', '被评价负责人', '职务', '应收份数', '实收份数', '总分合计', '平均分',
    ...items.map((item) => PERSON_AVERAGE_LABELS[item.code] ?? `${item.shortTitle}均分`)];
  addHeaderRow(personSheet, personHeaders, [24.43, ...personHeaders.slice(1).map(() => 17.29)], 17.5);
  for (const person of persons) {
    const stats = personStats.get(person.id)!;
    const row = personSheet.addRow([blank(person.departmentPath), person.name, blank(person.position),
      stats.expected, stats.received, stats.total, stats.average, ...stats.itemAverages]);
    row.height = 14.5;
  }
  styleDataCells(personSheet, personHeaders.length, 11, false);

  // 3. 部门汇总（全部启用部门，无被评价人的部门计 0）
  const departmentSheet = workbook.addWorksheet('部门汇总');
  const departmentHeaders = ['被评价部门', '被评价人数', '应收份数', '实收份数', '总分合计', '平均分',
    ...items.map((item) => DEPARTMENT_AVERAGE_LABELS[item.code] ?? `${item.shortTitle}均分`)];
  addHeaderRow(departmentSheet, departmentHeaders, [24, ...departmentHeaders.slice(1).map(() => 17.29)], 17.5);
  const departments = db.prepare('SELECT id, full_path FROM departments WHERE is_active = 1 ORDER BY sort_order, id')
    .all() as unknown as Array<{ id: number; full_path: string }>;
  for (const department of departments) {
    const members = persons.filter((person) => person.departmentId === Number(department.id));
    const stats = members.map((person) => personStats.get(person.id)!);
    const expected = stats.reduce((sum, entry) => sum + entry.expected, 0);
    const received = stats.reduce((sum, entry) => sum + entry.received, 0);
    const total = rounded(stats.reduce((sum, entry) => sum + entry.total, 0));
    const itemSums = items.map((_, index) => stats.reduce((sum, entry) => sum + entry.itemSums[index], 0));
    const row = departmentSheet.addRow([String(department.full_path), members.length, expected, received, total,
      received ? rounded(total / received) : null,
      ...itemSums.map((sum) => received ? rounded(sum / received) : null)]);
    row.height = 14.5;
  }
  styleDataCells(departmentSheet, departmentHeaders.length, 11, false);

  // 4. 评价人汇总
  const evaluatorSheet = workbook.addWorksheet('评价人汇总');
  const evaluatorHeaders = ['评价人部门', '评价人', '应评份数', '已提交份数', '本人给分合计', '本人给分平均'];
  addHeaderRow(evaluatorSheet, evaluatorHeaders, [28.57, ...evaluatorHeaders.slice(1).map(() => 17.29)], 17.5);
  for (const evaluator of activeEvaluators) {
    const authored = evaluationsByEvaluator.get(evaluator.id) ?? [];
    const expected = period.allowSameDepartment
      ? activeEvaluators.filter((target) => target.id !== evaluator.id).length
      : activeEvaluators.filter((target) => target.groupPath !== evaluator.groupPath).length;
    const total = rounded(authored.reduce((sum, evaluation) => sum + evaluation.total, 0));
    const row = evaluatorSheet.addRow([blank(evaluator.departmentPath), evaluator.name, expected, authored.length, total,
      authored.length ? rounded(total / authored.length) : null]);
    row.height = 14.5;
  }
  styleDataCells(evaluatorSheet, evaluatorHeaders.length, 11, false);

  // 5. 评价人矩阵：行=评价人，列=被评价人，本人始终留空；同组仅在关闭“允许相同部门互评”时留空，未提交填“未提交”
  const matrixSheet = workbook.addWorksheet('评价人矩阵');
  const matrixHeaders = ['评价人', ...persons.map((person) => person.name)];
  addHeaderRow(matrixSheet, matrixHeaders, [10, ...persons.map(() => 10)], 17.5);
  for (const evaluator of activeEvaluators) {
    const cells: Array<string | number | null> = [evaluator.name];
    for (const person of persons) {
      if (person.id === evaluator.id || (!period.allowSameDepartment && person.groupPath === evaluator.groupPath)) {
        cells.push(null);
        continue;
      }
      const evaluation = evaluationByPair.get(`${evaluator.id}:${person.id}`);
      cells.push(evaluation ? evaluation.total : '未提交');
    }
    const row = matrixSheet.addRow(cells);
    row.height = 17.5;
  }
  for (let rowIndex = 2; rowIndex <= matrixSheet.rowCount; rowIndex += 1) {
    const row = matrixSheet.getRow(rowIndex);
    styleHeaderCell(row.getCell(1));
    for (let columnIndex = 2; columnIndex <= matrixHeaders.length; columnIndex += 1) {
      const cell = row.getCell(columnIndex);
      cell.font = { name: 'Calibri', size: 10 };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: false };
    }
  }

  return { workbook, evaluationCount: evaluations.length };
}
