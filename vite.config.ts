import react from "@vitejs/plugin-react";
import { type Connect, type Plugin, defineConfig, loadEnv } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { HEADERS } from "./server/headers.ts";

/** Serves /api locally with the code that does it in production. Node reads those files as they are, so they hold only types that can be left out. */
function api(): Plugin {
  const serve = (use: Connect.Server) => {
    Object.assign(process.env, loadEnv("", import.meta.dirname, ""), { ...process.env });
    use.use(async (req, res, next) => {
      if (!req.url?.startsWith("/api/")) return next();
      try {
        // As a URL, because Windows takes no bare path here.
        const server = (await import(new URL("./server/index.ts", import.meta.url).href)) as typeof import("./server/index.ts");
        await server.api(new URL(req.url, "http://localhost").pathname, req, res);
      } catch (e) {
        console.error(e);
        if (!res.headersSent) res.writeHead(500);
        res.end();
      }
    });
  };
  return { name: "api", configureServer: (s) => serve(s.middlewares), configurePreviewServer: (s) => serve(s.middlewares) };
}

/** The fork test puts services of its own in the place of the real ones. */
const headers = { ...HEADERS };
const own = [process.env.VITE_RELAYER_URL, ...(process.env.VITE_PUBLIC_NODES?.split(",") ?? [])].flatMap((u) => (u ? new URL(u).origin : []));
headers["Content-Security-Policy"] = headers["Content-Security-Policy"]!.replace("connect-src", ["connect-src", ...new Set(own)].join(" "));

const shims = () => nodePolyfills({ globals: { Buffer: true, global: true, process: true } });

export default defineConfig({
  preview: { headers },
  // The SDK's file storage is for Node only; the bundler still wants the module to exist.
  resolve: { alias: { "fs/promises": `${import.meta.dirname}/src/no-fs.ts` } },
  plugins: [react(), shims(), api()],
  // The wallet, its proofs and every long sum run in workers, which are built on their own.
  worker: { format: "es", plugins: () => [shims()] },
  // The shims are put into the code only when a file is asked for. Found that late, they would reload the page a few seconds after the first start.
  optimizeDeps: { include: ["buffer", "process"].map((s) => `vite-plugin-node-polyfills/shims/${s}`) },
  // What is built in from others keeps its licences: the page's own list lies at /licenses.md.
  build: { license: { fileName: "licenses.md" }, assetsInlineLimit: 0, target: "es2022", chunkSizeWarningLimit: 6000 },
});
