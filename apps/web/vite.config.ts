import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 开发时把接口请求转给后端（apps/server，默认 8787 端口）。端到端测试用另一组端口和一个空库，靠这两个环境变量切过去。
// 保留浏览器原来的 Host，后端的防跨站检查才能认出这是本站请求（简写形式会把 Host 改成后端地址）。
const apiTarget = process.env.HC_API_URL ?? 'http://localhost:8787';
const webPort = Number(process.env.HC_WEB_PORT ?? 5173);
const proxy = { '/api': { target: apiTarget, changeOrigin: false } };

export default defineConfig({
  plugins: [react()],
  // 启动时就预打包这些依赖，免得页面打开后才发现新依赖、中途重新打包，导致同时加载两份 React
  optimizeDeps: { include: ['react', 'react-dom/client', 'react-router', '@tanstack/react-query', 'zod'] },
  server: { port: webPort, strictPort: true, proxy },
  // 端到端测试跑的是打包后的页面（vite preview），接口同样转给后端
  preview: { port: webPort, strictPort: true, proxy },
});
