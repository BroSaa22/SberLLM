import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const { SOCHI_PORT } = loadEnv(mode, process.cwd(), 'SOCHI_PORT');
  return {
    root: resolve('sochi'),
    envDir: process.cwd(),
    plugins: [react()],
    build: { outDir: resolve('sochi', 'dist'), emptyOutDir: true },
    server: {
      host: '127.0.0.1',
      port: 5174,
      strictPort: true,
      proxy: { '/api': 'http://127.0.0.1:' + (SOCHI_PORT || 8790) },
    },
  };
});
