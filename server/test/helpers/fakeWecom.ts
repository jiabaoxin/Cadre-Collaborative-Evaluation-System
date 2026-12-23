import { WecomClient } from '../../src/wecom.js';
import type { WecomConfig, WecomService, WecomDirectory } from '../../src/wecom.js';
import { roster } from '../../src/seed.js';

export const config: WecomConfig = { corpId: 'ww-test', agentId: '1000083', secret: 'test-secret-never-expose', baseUrl: 'http://app.test:4029' };
export class FakeWecom implements WecomService {
  config = config;
  identityCalls = 0;
  memberId = 'member.alpha';
  profile = { name: '企业测试成员', mobile: '' };
  mobileUsers = new Map<string, string>([[roster[0][2], 'member.alpha']]);
  lookups: string[] = [];
  error?: Error;
  openedError?: Error;
  sent: Array<{ userId: string; periodId: number; remaining: number }> = [];
  opened: Array<{ userId: string; periodId: number; remaining: number }> = [];
  directoryData: WecomDirectory = { departments: [], members: [] };
  directoryCalls = 0;
  authorizationUrl(state: string, qr: boolean) { return new WecomClient(this.config).authorizationUrl(state, qr); }
  async identity(_code: string) { this.identityCalls++; return this.memberId; }
  async member(_userId: string) { return this.profile; }
  async directory() { this.directoryCalls++; return this.directoryData; }
  async userIdByMobile(mobile: string) { this.lookups.push(mobile); return this.mobileUsers.get(mobile) ?? null; }
  async sendReminder(userId: string, period: { id: number }, remaining: number) {
    if (this.error) throw this.error;
    this.sent.push({ userId, periodId: period.id, remaining });
  }
  async sendPeriodOpened(userId: string, period: { id: number }, remaining: number) {
    if (this.openedError) throw this.openedError;
    this.opened.push({ userId, periodId: period.id, remaining });
  }
}
