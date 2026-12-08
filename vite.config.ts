import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5173, strictPort: true, open: false },
  preview: { port: 4173, strictPort: true },
  build: { target: 'es2023' },
});
