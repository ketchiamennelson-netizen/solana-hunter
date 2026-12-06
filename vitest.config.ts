import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], env: { DATABASE_URL: 'postgres://unused/test' } } });
