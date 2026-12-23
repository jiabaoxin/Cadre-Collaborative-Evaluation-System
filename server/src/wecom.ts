import { HttpError } from './http.js';

export interface WecomConfig {
  corpId: string;
  agentId: string;
  secret: string;
  baseUrl: string;
}

export interface WecomService {
  readonly config: WecomConfig;
  authorizationUrl(state: string, qr: boolean): string;
  identity(code: string): Promise<string>;
  member(userId: string): Promise<{ name: string; mobile: string }>;
  directory(): Promise<WecomDirectory>;
  userIdByMobile(mobile: string): Promise<string | null>;
  sendReminder(userId: string, period: { id: number; name: string; endAt: string }, remaining: number): Promise<void>;
  sendPeriodOpened(userId: string, period: { id: number; name: string; endAt: string }, remaining: number): Promise<void>;
}

export interface WecomDirectory {
  departments: Array<{ id: number; name: string; parentid: number; order?: number }>;
  members: Array<{ userid: string; name: string; department: number[]; main_department?: number; position?: string; mobile?: string; status?: number }>;
}

type ApiResult = Record<string, unknown>;
const validUserId = /^[A-Za-z0-9_.@-]{1,128}$/;
export function isWecomUserId(value: string): boolean { return validUserId.test(value) && value.toLowerCase() !== '@all'; }

export function wecomFromEnvironment(): WecomService | undefined {
  if (process.env.WECOM_ENABLED !== 'true') return undefined;
  const { WECOM_CORP_ID: corpId, WECOM_AGENT_ID: agentId, WECOM_SECRET: secret, WECOM_BASE_URL: baseUrl } = process.env;
  if (!corpId || !agentId || !secret || !baseUrl) throw new Error('企业微信配置不完整，请检查 WECOM_* 环境变量');
  return new WecomClient({ corpId, agentId, secret, baseUrl });
}

function apiError(code: number): HttpError {
  const messages: Record<number, string> = {
    40001: '企业微信应用凭证无效，请管理员检查配置',
    40013: '企业微信企业 ID 无效，请管理员检查配置',
    40029: '企业微信授权已失效，请重新登录',
    40014: '企业微信访问凭证已失效，请重试',
    42001: '企业微信访问凭证已过期，请重试',
    48002: '企业微信接口权限不足，请管理员检查应用权限',
    60011: '该成员不在企业微信应用可见范围内',
    60020: '服务器 IP 尚未加入企业微信的企业可信 IP',
    81013: '企业微信成员未加入应用可见范围',
  };
  return new HttpError(502, `${messages[code] ?? '企业微信服务调用失败，请稍后重试'}（${code}）`);
}

function html(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

export class WecomClient implements WecomService {
  readonly config: WecomConfig;
  private token?: { value: string; expiresAt: number };
  private pendingToken?: Promise<string>;

  constructor(config: WecomConfig, private readonly fetcher: typeof fetch = fetch) {
    const url = new URL(config.baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash || !/^\d+$/.test(config.agentId)) {
      throw new Error('企业微信 WECOM_BASE_URL 必须为站点根地址，AgentId 必须为数字');
    }
    this.config = { ...config, baseUrl: url.origin };
  }

  authorizationUrl(state: string, qr: boolean): string {
    const url = new URL(qr ? 'https://open.work.weixin.qq.com/wwopen/sso/qrConnect' : 'https://open.weixin.qq.com/connect/oauth2/authorize');
    url.search = new URLSearchParams({
      appid: this.config.corpId, agentid: this.config.agentId,
      redirect_uri: `${this.config.baseUrl}/api/auth/wecom/callback`,
      response_type: 'code', scope: 'snsapi_base', state,
    }).toString();
    if (!qr) url.hash = 'wechat_redirect';
    return url.toString();
  }

  private async fetchJson(url: URL, options?: RequestInit): Promise<ApiResult> {
    try {
      const response = await this.fetcher(url, { ...options, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error('upstream');
      const result: unknown = await response.json();
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('upstream');
      return result as ApiResult;
    } catch {
      // Never expose request URLs: they contain the application secret or token.
      throw new HttpError(502, '无法连接企业微信服务，请稍后重试');
    }
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now()) return this.token.value;
    if (this.pendingToken) return this.pendingToken;
    this.pendingToken = (async () => {
      const url = new URL('https://qyapi.weixin.qq.com/cgi-bin/gettoken');
      url.search = new URLSearchParams({ corpid: this.config.corpId, corpsecret: this.config.secret }).toString();
      const result = await this.fetchJson(url);
      if (Number(result.errcode)) throw apiError(Number(result.errcode));
      if (typeof result.access_token !== 'string' || !result.access_token || !(Number(result.expires_in) > 60)) throw new HttpError(502, '企业微信返回的访问凭证无效');
      this.token = { value: result.access_token, expiresAt: Date.now() + (Number(result.expires_in) - 60) * 1000 };
      return this.token.value;
    })();
    try { return await this.pendingToken; }
    finally { this.pendingToken = undefined; }
  }

  private async call(endpoint: string, params: Record<string, string> = {}, body?: object): Promise<ApiResult> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const url = new URL(`https://qyapi.weixin.qq.com/cgi-bin/${endpoint}`);
      url.search = new URLSearchParams({ access_token: await this.accessToken(), ...params }).toString();
      const result = await this.fetchJson(url, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
      const code = Number(result.errcode ?? 0);
      if ([40014, 42001].includes(code) && attempt === 0) { this.token = undefined; continue; }
      if (code) throw apiError(code);
      return result;
    }
    throw new HttpError(502, '企业微信服务暂不可用');
  }

  async identity(code: string): Promise<string> {
    const result = await this.call('auth/getuserinfo', { code });
    const userId = result.userid ?? result.UserId;
    if (typeof userId !== 'string' || !isWecomUserId(userId)) throw new HttpError(403, '请使用本企业的成员账号登录，并确认已加入应用可见范围');
    return userId;
  }

  async member(userId: string): Promise<{ name: string; mobile: string }> {
    if (!isWecomUserId(userId)) throw new HttpError(400, '企业微信成员账号格式不正确');
    const result = await this.call('user/get', { userid: userId });
    if (typeof result.userid !== 'string' || result.userid.toLowerCase() !== userId.toLowerCase()) throw new HttpError(502, '企业微信成员信息不一致');
    return { name: typeof result.name === 'string' && result.name.trim() ? result.name.trim() : userId,
      mobile: typeof result.mobile === 'string' && /^1\d{10}$/.test(result.mobile) ? result.mobile : '' };
  }

  async userIdByMobile(mobile: string): Promise<string | null> {
    if (!/^1\d{10}$/.test(mobile)) return null;
    try {
      const result = await this.call('user/getuserid', {}, { mobile });
      return typeof result.userid === 'string' && isWecomUserId(result.userid) ? result.userid : null;
    } catch (error) {
      if (error instanceof HttpError && /（(?:46004|60011)）/.test(error.message)) return null;
      throw error;
    }
  }

  async directory(): Promise<WecomDirectory> {
    const result = await this.call('department/list');
    if (!Array.isArray(result.department) || !result.department.length) throw new HttpError(502, '企业微信未返回可同步的部门');
    const departments = result.department as WecomDirectory['departments'];
    const members = new Map<string, WecomDirectory['members'][number]>();
    let index = 0;
    // Query every visible department: newer APIs do not always honor fetch_child.
    async function worker(client: WecomClient) {
      while (index < departments.length) {
        const department = departments[index++];
        const response = await client.call('user/list', { department_id: String(department.id), fetch_child: '0' });
        if (!Array.isArray(response.userlist)) throw new HttpError(502, '企业微信成员列表不完整，本次同步未保存');
        for (const value of response.userlist as WecomDirectory['members']) {
          if (!isWecomUserId(value.userid)) throw new HttpError(502, '企业微信成员账号格式不正确');
          const previous = members.get(value.userid.toLowerCase());
          members.set(value.userid.toLowerCase(), { ...previous, ...value,
            department: [...new Set([...(previous?.department ?? []), ...(value.department ?? []), department.id])] });
        }
      }
    }
    const outcomes = await Promise.allSettled([worker(this), worker(this), worker(this), worker(this)]);
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    if (rejected?.status === 'rejected') throw rejected.reason;
    if (!members.size) throw new HttpError(502, '企业微信通讯录为空，本次同步未保存');
    return { departments, members: [...members.values()] };
  }

  async sendPeriodOpened(userId: string, period: { id: number; name: string; endAt: string }, remaining: number): Promise<void> {
    await this.sendCard(userId, period, remaining, true);
  }

  async sendReminder(userId: string, period: { id: number; name: string; endAt: string }, remaining: number): Promise<void> {
    await this.sendCard(userId, period, remaining, false);
  }

  private async sendCard(userId: string, period: { id: number; name: string; endAt: string }, remaining: number, opened: boolean): Promise<void> {
    if (!isWecomUserId(userId)) throw new HttpError(400, '企业微信成员账号格式不正确');
    const url = new URL('/', this.config.baseUrl);
    url.searchParams.set('periodId', String(period.id));
    const deadline = new Date(period.endAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
    const result = await this.call('message/send', {}, {
      touser: userId, msgtype: 'textcard', agentid: Number(this.config.agentId),
      textcard: {
        title: opened ? '新的干部协同评价已开启' : '干部协同评价催办提醒',
        description: `<div class="normal">${html(period.name)}${opened ? '已开启，您有' : '还有'} ${remaining} 项评价${opened ? '待完成' : '未提交'}，请及时填写。</div><div class="gray">截止时间：${html(deadline)}</div>`,
        url: url.toString(), btntxt: '立即填写',
      },
      enable_duplicate_check: 1, duplicate_check_interval: opened ? 1800 : 60,
    });
    if (result.invaliduser || result.unlicenseduser) throw new HttpError(502, '企业微信通知未送达，请检查成员账号、应用可见范围及应用许可');
  }
}
