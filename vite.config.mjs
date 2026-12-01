import { defineConfig } from 'vite';

const proxy = {
  '/api': {
    target: process.env.SL_API_TARGET || 'http://127.0.0.1:8000',
    changeOrigin: false,
  },
};

export default defineConfig(({ mode }) => mode === 'demo' ? {
  build: { outDir: 'dist-demo' },
} : {
  server: { proxy },
  preview: { proxy },
});
