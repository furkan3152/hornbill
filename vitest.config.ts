import { defineConfig } from "vitest/config";

// Its own file, so tests run on Node and not on the app's browser shims.
export default defineConfig({ test: {
    // Tests on a local chain take several seconds on a slow machine.
    testTimeout: 30_000, include: ["test/*.test.ts"] } });
