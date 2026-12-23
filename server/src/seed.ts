import type { DatabaseSync } from 'node:sqlite';
import { LEVELS } from '@cadre/shared';
import type { EvaluationItem, LevelKey } from '@cadre/shared';
import { hashPassword } from './security.js';

export const INITIAL_PASSWORD = 'Tr@123456';
/** 管理后台新增人员、重置密码及 CSV 导入未指定密码时的默认初始密码。 */
export const DEFAULT_INITIAL_PASSWORD = 'Tr123456#';
export const ADMIN_PHONE = '13800000000';
export const ADMIN_PASSWORD = 'Admin@123456';

export const roster = [
  [1, '梁三龙', '18531243057', '技术中心', '天瑞公司/技术中心', '总监'],
  [2, '王峰', '18729292658', '模具部', '天瑞公司/技术中心/模具部', '副部长'],
  [3, '段晓峰', '17389185387', '软饰开发部', '天瑞公司/技术中心/软饰开发部', '部长'],
  [4, '申飞涛', '15129937201', '硬饰开发部', '天瑞公司/技术中心/硬饰开发部', '部长'],
  [5, '顾佳益', '15861667987', '商务中心', '天瑞公司/商务中心', '总监'],
  [6, '蒋勇', '15596169910', '项目部', '天瑞公司/商务中心/项目部', '部长'],
  [7, '陈浩东', '15091715808', '销售二部', '天瑞公司/商务中心/销售二部', '部长'],
  [8, '张旭', '15529598972', '销售科', '天瑞公司/商务中心/销售二部/销售科', '副部长'],
  [9, '李毫', '13572166123', '办公室', '天瑞公司/物业公司/办公室', '主任'],
  [10, '沈鹏伟', '15829022456', '物业部', '天瑞公司/物业公司/物业部', '物业经理'],
  [11, '杨扬', '18591757991', '采供部', '天瑞公司/运营中心/采供部', '部长'],
  [12, '杨贤娥', '18392558362', '仓储部', '天瑞公司/运营中心/仓储部', '部长'],
  [13, '王三虎', '18792388872', '鄠邑工厂', '天瑞公司/运营中心/鄠邑工厂', '厂长'],
  [14, '胡亚飞', '18901416525', '模修工厂', '天瑞公司/运营中心/模修工厂', '厂长'],
  [15, '赵小龙', '18682908151', '设备部', '天瑞公司/运营中心/设备部', '设备部经理'],
  [16, '王胜', '18566664672', '注塑工厂', '天瑞公司/运营中心/注塑工厂', '厂长'],
  [17, '张静蓉', '13772690681', '财务部', '天瑞公司/支持中心/财务部', '财务总监'],
  [18, '张楠', '18082272907', '招聘培训科', '天瑞公司/支持中心/人力资源部/招聘培训科', '副部长'],
  [19, '孙玉冰', '18991255158', '组织发展科', '天瑞公司/支持中心/人力资源部/组织发展科', '副部长'],
  [20, '袁国通', '19992779986', '信息部', '天瑞公司/支持中心/信息部', '运维工程师'],
  [21, '闫建儒', '18292474580', '质量部', '天瑞公司/支持中心/质量部', '质量主管'],
  [22, '朱慧铃', '18616300895', '总经办', '天瑞公司/总经办', '执行总经理'],
  [23, '侯雨茜', '18991980815', '总经办', '天瑞公司/总经办', '董事长助理'],
  [24, '杨硕', '13008494609', '总经办', '天瑞公司/总经办', '法务副总'],
  [25, '侯琰', '17392520759', '销售一部', '臻瑞公司/商务中心/销售一部', '副部长'],
  [26, '郑军鹏', '15829092398', '销售一部', '臻瑞公司/商务中心/销售一部', '总监'],
  [27, '马军平', '18629170046', '宝鸡二厂', '臻瑞公司/运营中心/宝鸡二厂', '厂长'],
  [28, '净万强', '18192008522', '宝鸡一厂', '臻瑞公司/运营中心/宝鸡一厂', '负责人'],
  [29, '赵永博', '15129502231', '内饰工厂', '臻瑞公司/运营中心/内饰工厂', '厂长'],
  [30, '罗慧', '17762178228', '办公室', '臻瑞公司/运营中心/外饰二厂/办公室', '厂长'],
  [31, '李文', '17391203826', '办公室', '臻瑞公司/运营中心/外饰二厂/办公室', '副厂长'],
  [32, '杨洪奇', '13677609986', '外饰一厂', '臻瑞公司/运营中心/外饰一厂', '厂长'],
  [33, '李鹏', '13484526252', '财务部', '臻瑞公司/支持中心/财务部', '财务总监'],
] as const;

const itemSeed: Array<Omit<EvaluationItem, 'id'>> = [
  {
    code: 'response', title: '协同需求响应是否及时（有无已读不回、久拖不答）', shortTitle: '响应及时',
    prompt: '有无已读不回、久拖不答', sortOrder: 1,
    anchors: {
      excellent: '在约定期限内书面反馈承接意见、风险或调整方案，无拖延；',
      good: '基本按时反馈，偶经提醒回复，无长期搁置；',
      average: '多次催促方予反馈，存在已读不回；',
      poor: '拒不反馈，未给出任何书面意见。',
    },
  },
  {
    code: 'closure', title: '承诺事项是否按节点闭环（有无反复延期、只承诺不落地）', shortTitle: '承诺闭环',
    prompt: '有无反复延期、只承诺不落地', sortOrder: 2,
    anchors: {
      excellent: '按期交付，成果达标，主动预警风险，闭环完整；',
      good: '基本按期完成，少量延期但提前报备并采取补救；',
      average: '无正当理由延期，需反复督办；',
      poor: '不承接、不落实，造成交付、验收或结算卡点。',
    },
  },
  {
    code: 'information', title: '信息同步是否真实完整（有无两套说法、报喜不报忧）', shortTitle: '信息真实',
    prompt: '有无两套说法、报喜不报忧', sortOrder: 3,
    anchors: {
      excellent: '对内、对其他部门、向总经理汇报口径统一，关键信息公开完整；',
      good: '基本一致，偶有偏差并能及时更正；',
      average: '存在选择性汇报、报喜不报忧，需反复核对；',
      poor: '刻意提供两套信息、隐瞒风险、误导决策。',
    },
  },
  {
    code: 'dispute', title: '争议处理与大局意识（有无甩锅、只提困难不提方案）', shortTitle: '大局意识',
    prompt: '有无甩锅、只提困难不提方案', sortOrder: 4,
    anchors: {
      excellent: '遇分歧带问题与备选方案沟通，主动寻求可行方案；',
      good: '配合例会协调，执行会议决议；',
      average: '本位主义突出，只提困难不提方案；',
      poor: '拒不执行会议决议，消极对抗，阻碍事项推进。',
    },
  },
  {
    code: 'management', title: '内部管理传导（有无推诿、绕流程）', shortTitle: '管理传导',
    prompt: '有无推诿、绕流程', sortOrder: 5,
    anchors: {
      excellent: '本部门人员按流程配合，出现卡点主动内部处置；',
      good: '偶有配合问题，能及时纠偏；',
      average: '下属多次推诿，干部未主动管理；',
      poor: '纵容下属拒绝配合、绕流程、越级反映，管理失效。',
    },
  },
];

export function defaultScores(): Record<LevelKey, number> {
  return Object.fromEntries(LEVELS.map((level) => [level.key, level.defaultScore])) as Record<LevelKey, number>;
}

export function currentItems(db: DatabaseSync): EvaluationItem[] {
  const rows = db.prepare('SELECT * FROM evaluation_items WHERE is_active = 1 ORDER BY sort_order, id').all() as unknown as Array<Record<string, unknown>>;
  return rows.map((row) => ({
    id: Number(row.id), code: String(row.code), title: String(row.title), shortTitle: String(row.short_title),
    prompt: String(row.prompt), sortOrder: Number(row.sort_order), anchors: JSON.parse(String(row.anchors_json)),
  }));
}

export function evaluationGroupPath(fullPath: string): string {
  if (fullPath === '天瑞公司/商务中心/销售二部/销售科') return '天瑞公司/商务中心/销售二部';
  if (fullPath === '天瑞公司/支持中心/人力资源部/招聘培训科' || fullPath === '天瑞公司/支持中心/人力资源部/组织发展科') {
    return '天瑞公司/支持中心/人力资源部';
  }
  return fullPath;
}

export function seedDatabase(db: DatabaseSync): void {
  const existing = db.prepare('SELECT COUNT(*) AS count FROM users').get() as { count: number };
  if (Number(existing.count) > 0) return;

  db.exec('BEGIN IMMEDIATE');
  try {
    const now = new Date().toISOString();
    const addDepartment = db.prepare(`INSERT INTO departments
      (name, company, full_path, evaluation_group_path, sort_order, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`);
    const departmentIds = new Map<string, number>();
    let order = 0;
    for (const row of roster) {
      const fullPath = row[4];
      if (!departmentIds.has(fullPath)) {
        const result = addDepartment.run(row[3], String(fullPath).split('/')[0], fullPath, evaluationGroupPath(fullPath), ++order, now, now);
        departmentIds.set(fullPath, Number(result.lastInsertRowid));
      }
    }

    const addUser = db.prepare(`INSERT INTO users
      (phone, name, password_hash, role, department_id, position, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`);
    for (const row of roster) {
      addUser.run(row[2], row[1], hashPassword(INITIAL_PASSWORD), 'evaluator', departmentIds.get(row[4])!, row[5], now, now);
    }
    addUser.run(ADMIN_PHONE, '系统管理员', hashPassword(ADMIN_PASSWORD), 'admin', null, '系统管理员', now, now);

    const addItem = db.prepare(`INSERT INTO evaluation_items
      (code, title, short_title, prompt, sort_order, anchors_json, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)`);
    for (const item of itemSeed) {
      addItem.run(item.code, item.title, item.shortTitle, item.prompt, item.sortOrder, JSON.stringify(item.anchors));
    }
    const scores = defaultScores();
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('scores', JSON.stringify(scores));
    const items = currentItems(db);
    const addPeriod = db.prepare(`INSERT INTO periods
      (name, year, quarter, start_at, end_at, status, scores_json, items_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    addPeriod.run('2026年第4季度', 2026, 4, '2026-10-01T00:00:00.000Z', '2027-01-10T23:59:59.999Z',
      'open', JSON.stringify(scores), JSON.stringify(items), now, now);
    addPeriod.run('2027年第1季度', 2027, 1, '2027-01-01T00:00:00.000Z', '2027-03-31T23:59:59.999Z',
      'draft', JSON.stringify(scores), JSON.stringify(items), now, now);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
