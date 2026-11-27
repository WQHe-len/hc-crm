import { Hono, type Context } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { serveStatic } from '@hono/node-server/serve-static';
import { beijingDate, type ApiErrorBody } from '@hc/shared';
import { registerAdminRoutes } from './accounts/routes';
import { registerAssistantRoutes } from './assistant/routes';
import { registerLoginRoute, registerSessionRoutes } from './auth/routes';
import { registerCaseRoutes } from './cases/routes';
import { registerCustomerRoutes } from './customers/routes';
import { registerFollowupRoutes } from './followups/routes';
import { registerHomeRoutes } from './home/routes';
import { registerImportRoutes } from './import/routes';
import { registerSystemRoutes } from './system/routes';
import { HttpError } from './http/errors';
import { originGuard, requestContext, requireAuth } from './http/middleware';
import type { AppDeps, AppEnv } from './http/types';

export function createApp(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  const webDist = deps.config.webDist ?? null;
  app.use(
    '*',
    secureHeaders({
      strictTransportSecurity: deps.config.env === 'production' ? 'max-age=31536000; includeSubDomains' : false,
      // 后端自己提供网页时，只许加载本站的脚本、样式和图片（页面不引用任何外部资源）
      ...(webDist
        ? {
            contentSecurityPolicy: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'"],
              styleSrc: ["'self'", "'unsafe-inline'"],
              imgSrc: ["'self'", 'data:', 'blob:'],
              fontSrc: ["'self'", 'data:'],
              connectSrc: ["'self'"],
              objectSrc: ["'none'"],
              baseUri: ["'self'"],
              formAction: ["'self'"],
              frameAncestors: ["'none'"],
            },
          }
        : {}),
    }),
  );
  app.use('/api/*', requestContext(deps));
  app.use('/api/*', originGuard(deps));

  // 不需要登录的接口
  app.get('/api/health', (c) => c.json({ ok: true, today: beijingDate(deps.now()) }));
  registerLoginRoute(app, deps);

  // 下面的接口都要登录；还没改初始密码的账号只能改密码和退出
  app.use('/api/*', requireAuth);
  registerSessionRoutes(app, deps);
  registerAdminRoutes(app, deps);
  registerSystemRoutes(app, deps);
  // 看板、按销售在 /api/customers/ 下面，要排在 /api/customers/:id 之前
  registerFollowupRoutes(app, deps);
  registerCustomerRoutes(app, deps);
  registerCaseRoutes(app, deps);
  registerHomeRoutes(app, deps);
  registerImportRoutes(app, deps);
  registerAssistantRoutes(app, deps);

  if (webDist) serveWeb(app, webDist);

  app.notFound((c) => (c.req.path.startsWith('/api/') ? c.json({ error: '没有这个接口' } satisfies ApiErrorBody, 404) : c.text('Not Found', 404)));
  app.onError((err, c) => {
    if (err instanceof HttpError) {
      const body: ApiErrorBody = { error: err.message };
      if (err.code) body.code = err.code;
      if (err.fields) body.fields = err.fields;
      return c.json(body, err.status, err.headers);
    }
    console.error(err);
    return c.json({ error: '服务器出错了，请稍后再试' } satisfies ApiErrorBody, 500);
  });

  return app;
}

/**
 * 正式环境：后端直接提供打包好的网页（apps/web/dist）。
 * /assets 下的文件名带内容指纹，长期缓存；index.html 不缓存，更新版本后大家刷新一下就是新版。
 * 其余页面地址（/customers/list 这类）都交给前端路由，返回 index.html。
 */
function serveWeb(app: Hono<AppEnv>, root: string): void {
  const isApi = (c: Context) => c.req.path.startsWith('/api/');
  const files = serveStatic({ root });
  const index = serveStatic({ root, path: 'index.html' });
  // 缓存规则：在文件发出去之前补到响应头上
  app.use('*', async (c, next) => {
    if (isApi(c)) return next();
    await next();
    if (c.res.status !== 200) return;
    if (c.req.path.startsWith('/assets/')) c.res.headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    else if ((c.res.headers.get('content-type') ?? '').startsWith('text/html')) c.res.headers.set('Cache-Control', 'no-cache');
  });
  app.use('*', (c, next) => (isApi(c) ? next() : files(c, next)));
  app.get('*', (c, next) => (isApi(c) || c.req.path.startsWith('/assets/') ? next() : index(c, next)));
}

export type App = ReturnType<typeof createApp>;
