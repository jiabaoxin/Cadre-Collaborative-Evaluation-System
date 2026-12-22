import { execFile } from 'node:child_process';

const url = process.env.SYSTEM_URL || 'http://localhost:3000';
const healthUrl = new URL('/api/health', url).toString();

for (let attempt = 0; attempt < 60; attempt += 1) {
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(1500) });
    if (response.ok) {
      execFile('cmd', ['/c', 'start', '', url], { windowsHide: true });
      process.exit(0);
    }
  } catch {
    // The server may still be initializing its database.
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
}

console.error('服务启动超时，未自动打开浏览器。请查看服务窗口中的错误信息。');
process.exit(1);
