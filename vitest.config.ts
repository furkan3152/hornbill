import { defineConfig } from "vitest/config";

// Its own file, so tests run on Node and not on the app's browser shims.
export default defineConfig({ test: { include: ["test/*.test.ts"] } });
