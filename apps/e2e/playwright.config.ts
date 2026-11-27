/**
 * 浏览器端到端测试（规则文档第 15 节）：真的打开页面去点。
 * 每次运行：打包网页，起一个空库的后端，由后端直接提供网页（scripts/serve-api.sh）——和正式环境的跑法一样，
 * 内容安全策略这些也一起测到。端口和开发用的错开，互不影响。
 * 浏览器用本机装的 Google Chrome，不另外下载。
 *
 *   pnpm e2e            # 在仓库根目录运行
 *   pnpm e2e --headed   # 看着浏览器跑
 */
import { defineConfig } from '@playwright/test';
import { ADMIN, BASE_URL, E2E_PORT, MODEL_PORT } from './tests/accounts';

export default defineConfig({
  testDir: './tests',
  // 所有用例共用一个库，按文件顺序一个一个跑
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: BASE_URL,
    channel: 'chrome',
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'setup', testMatch: /setup\.ts$/ },
    { name: 'e2e', testMatch: /\.spec\.ts$/, dependencies: ['setup'] },
  ],
  webServer: [
    // 清宝用的假模型：不连外网，每次回话一样
    {
      command: 'node scripts/fake-model.mjs',
      url: `http://127.0.0.1:${MODEL_PORT}/health`,
      env: { E2E_MODEL_PORT: String(MODEL_PORT) },
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'sh scripts/serve-api.sh',
      url: `${BASE_URL}/api/health`,
      env: {
        E2E_PORT: String(E2E_PORT),
        E2E_ADMIN_USERNAME: ADMIN.username,
        E2E_ADMIN_PASSWORD: ADMIN.password,
        // 清宝接假模型；密钥是随便写的，假模型不检查
        ASSISTANT_BASE_URL: `http://127.0.0.1:${MODEL_PORT}/v4`,
        ASSISTANT_API_KEY: 'e2e-fake-key',
        ASSISTANT_CHAT_MODEL: 'e2e-fake-model',
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
