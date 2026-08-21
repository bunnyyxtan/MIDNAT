import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Pure-logic tests only (freshness law, lifecycle machines, chart math).
// Component code is exercised through the running terminal, not jsdom.
export default defineConfig({
  resolve: {
    // Mirror tsconfig paths: app modules import each other via '@/'.
    alias: { '@': path.resolve(import.meta.dirname, 'src') },
  },
  test: {
    environment: 'node',
    // server/ holds the production server, which is plain .mjs so the runtime
    // needs no build step of its own.
    include: ['src/**/*.test.ts', 'server/**/*.test.mjs'],
  },
});
