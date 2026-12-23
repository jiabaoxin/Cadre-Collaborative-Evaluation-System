import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import cookieParser from 'cookie-parser';
import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DatabaseSync } from 'node:sqlite';
import { sessionMiddleware } from './auth.js';
import { openDatabase } from './db.js';
import { HttpError } from './http.js';
import { createAuthRouter } from './routes/auth.js';
import { createEvaluationRouter } from './routes/evaluations.js';
import { createAdminRouter } from './routes/admin.js';
import { createWecomRouter } from './routes/wecom.js';
import { wecomFromEnvironment } from './wecom.js';
import type { WecomService } from './wecom.js';
import { createPersonnelGroupsRouter } from './routes/personnelGroups.js';

export interface AppOptions {
  db?: DatabaseSync;
  databasePath?: string;
  serveStatic?: boolean;
  secureCookies?: boolean;
  sessionDays?: number;
  wecom?: WecomService | false;
}

function staticDirectory(): string | null {
  const moduleRoot = fileURLToPath(new URL('../..', import.meta.url));
  const candidates = [
    resolve(process.cwd(), 'client/dist'),
    resolve(process.cwd(), '../client/dist'),
    resolve(moduleRoot, 'client/dist'),
  ];
  return candidates.find((directory) => existsSync(resolve(directory, 'index.html'))) ?? null;
}

export function createApp(options: AppOptions = {}) {
  const db = options.db ?? openDatabase(options.databasePath ?? ':memory:');
  const app = express();
  const wecom = options.wecom === false ? undefined : options.wecom ?? wecomFromEnvironment();
  app.disable('x-powered-by');
  app.set('db', db);
  app.set('secureCookies', options.secureCookies ?? (process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : process.env.NODE_ENV === 'production'));
  app.set('sessionDays', options.sessionDays ?? Number(process.env.SESSION_DAYS ?? 7));
  app.set('wecom', wecom);
  app.locals.db = db;
  app.locals.ownsDatabase = !options.db;

  app.use((req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin) {
      const origin = req.headers.origin;
      const expected = `${req.protocol}://${req.get('host')}`;
      if (origin !== expected) {
        res.status(403).json({ error: '请求来源不正确，请从本站页面操作' });
        return;
      }
    }
    next();
  });
  app.use(express.text({ type: 'text/csv', limit: '2mb' }));
  app.use(express.json({ limit: '2mb' }));
  app.use(cookieParser());
  app.use(sessionMiddleware(db));

  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.use('/api', createAuthRouter(db, app));
  app.use('/api', createWecomRouter(db, wecom));
  app.use('/api', createEvaluationRouter(db));
  app.use('/api/admin', createPersonnelGroupsRouter(db));
  app.use('/api/admin', createAdminRouter(db));
  app.use('/api', (_req, res) => res.status(404).json({ error: '接口不存在' }));

  if (options.serveStatic !== false) {
    const directory = staticDirectory();
    if (directory) {
      app.use(express.static(directory, { index: false, maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0 }));
      app.get(/.*/, (_req, res) => res.sendFile(resolve(directory, 'index.html')));
    }
  }

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message, ...(error.fields ? { fields: error.fields } : {}) });
      return;
    }
    if (error instanceof SyntaxError && 'body' in error) {
      res.status(400).json({ error: 'JSON请求内容格式不正确' });
      return;
    }
    if (error && typeof error === 'object' && 'type' in error && error.type === 'entity.too.large') {
      res.status(413).json({ error: '请求内容过大' });
      return;
    }
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (code.includes('CONSTRAINT') || code.includes('SQLITE_CONSTRAINT')) {
      res.status(409).json({ error: '数据已存在或不满足约束，请检查后重试' });
      return;
    }
    console.error(error);
    res.status(500).json({ error: '服务器处理请求时发生错误，请稍后重试' });
  });
  return app;
}
