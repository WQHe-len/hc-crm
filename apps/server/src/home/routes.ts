/** 首页的接口（规则文档 6.2、第 9 节） */
import type { Hono } from 'hono';
import { currentAuth } from '../http/middleware';
import type { AppDeps, AppEnv } from '../http/types';
import { homeView } from './home';

export function registerHomeRoutes(app: Hono<AppEnv>, deps: AppDeps): void {
  app.get('/api/home', (c) => c.json(homeView(deps.db, deps.now(), currentAuth(c).user)));
}
