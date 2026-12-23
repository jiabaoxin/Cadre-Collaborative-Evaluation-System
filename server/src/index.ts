import { config } from 'dotenv';
import { basename, resolve } from 'node:path';
import { createApp } from './app.js';
import { openDatabase } from './db.js';
import { startNotificationWorker } from './wecomNotices.js';
import type { WecomService } from './wecom.js';
import { startDirectoryWorker } from './wecomDirectory.js';

const cwd = process.cwd();
const projectRoot = basename(cwd).toLowerCase() === 'server' ? resolve(cwd, '..') : cwd;
config({ path: resolve(projectRoot, '.env') });
if (projectRoot !== cwd) config({ path: resolve(cwd, '.env'), override: true });
const databasePath = process.env.DATABASE_PATH ? resolve(projectRoot, process.env.DATABASE_PATH) : resolve(projectRoot, 'data/cadre-review.db');
const db = openDatabase(databasePath);
const app = createApp({ db });
const wecom = app.get('wecom') as WecomService | undefined;
const stopNotifications = wecom ? startNotificationWorker(db, wecom) : async () => {};
const stopDirectory = wecom ? startDirectoryWorker(db, wecom) : async () => {};
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';
const server = app.listen(port, host, () => {
  console.log(`干部协同评价服务已启动：http://localhost:${port}`);
  console.log(`数据库：${databasePath}`);
});

let closing = false;
function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  console.log(`收到${signal}，正在安全关闭服务...`);
  server.close(async () => {
    await stopNotifications();
    await stopDirectory();
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
