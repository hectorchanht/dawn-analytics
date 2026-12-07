import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Inline posthog-js so vi.resetModules() hands each real-SDK test a fresh
    // SDK singleton (an externalised node_modules dep would survive the reset
    // and ignore every init after the first).
    server: { deps: { inline: ['posthog-js'] } },
  },
});
