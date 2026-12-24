import react from "@vitejs/plugin-react";
import { type Connect, type Plugin, defineConfig, loadEnv } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { HEADERS } from "./server/headers.ts";

/** Serves /api locally the way server/index.ts does in production. Node reads those files as they are, so they hold only types that can be left out. */
function api(): Plugin {
  const serve = (use: Connect.Server) => {
    Object.assign(process.env, loadEnv("", import.meta.dirname, ""), { ...process.env });
    use.use("/api", async (req, res) => {
      const name = /^\/(rpc|links|payouts)$/.exec(req.url ?? "")?.[1];
      if (!name) return void res.writeHead(404).end();
      let body = "";
      for await (const c of req) body += c;
      try {
        const handlers = (await import(`${import.meta.dirname}/server/${name}.ts`)) as Record<string, (r: Request) => Promise<Response>>;
        const run = handlers[req.method ?? ""];
        if (!run) return void res.writeHead(405).end();
        const r = await run(new Request("http://localhost/", req.method === "POST" ? { method: "POST", body } : {}));
        res.writeHead(r.status, { "content-type": "application/json" }).end(await r.text());
      } catch (e) {
        console.error(e);
        res.writeHead(500).end();
      }
    });
  };
  return { name: "api", configureServer: (s) => serve(s.middlewares), configurePreviewServer: (s) => serve(s.middlewares) };
}

/** The fork test puts services of its own in the place of the real ones. */
const headers = { ...HEADERS };
const own = [process.env.VITE_ASP_URL, ...(process.env.VITE_PUBLIC_NODES?.split(",") ?? [])].flatMap((u) => (u ? new URL(u).origin : []));
headers["Content-Security-Policy"] = headers["Content-Security-Policy"]!.replace("connect-src", ["connect-src", ...new Set(own)].join(" "));

const shims = () => nodePolyfills({ globals: { Buffer: true, global: true, process: true } });

export default defineConfig({
  preview: { headers },
  // The SDK's file storage is for Node only; the bundler still wants the module to exist.
  resolve: { alias: { "fs/promises": `${import.meta.dirname}/src/no-fs.ts` } },
  plugins: [react(), shims(), api()],
  // The wallet, its proofs and every long sum run in workers, which are built on their own.
  worker: { format: "es", plugins: () => [shims()] },
  build: { assetsInlineLimit: 0, target: "es2022", chunkSizeWarningLimit: 6000 },
});
