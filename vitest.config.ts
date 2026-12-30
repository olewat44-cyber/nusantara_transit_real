import { defineConfig } from 'vitest/config';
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
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globals: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    fileParallelism: false,
  },
});
