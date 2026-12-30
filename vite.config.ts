import { defineConfig } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@engine': path.resolve(rootDir, './src/engine'),
      '@worker': path.resolve(rootDir, './src/worker'),
      '@render': path.resolve(rootDir, './src/render'),
      '@storage': path.resolve(rootDir, './src/storage'),
      '@store': path.resolve(rootDir, './src/store'),
      '@ui': path.resolve(rootDir, './src/ui'),
      '@app': path.resolve(rootDir, './src/app'),
    },
  },
  publicDir: 'public',
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2022',
    chunkSizeWarningLimit: 1800,
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    open: false,
  },
});
