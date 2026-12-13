import { defineConfig } from 'vitest/config';

// Only this checkout's tests (agent worktrees under .claude/ hold their own copies).
export default defineConfig({
  test: { include: ['tests/**/*.test.{ts,tsx}'] },
});
