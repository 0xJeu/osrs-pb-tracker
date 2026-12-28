/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  server: process.env.PBT_DEV_API_PROXY ? { proxy: { '/api': process.env.PBT_DEV_API_PROXY } } : undefined,
  plugins: [react()],
  test: {
    exclude: ['e2e/**', 'node_modules/**'],
    environment: 'jsdom',
    setupFiles: ['./test/setup.ts'],
  },
});
