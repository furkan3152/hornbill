import { readFileSync } from "node:fs";
import react from "@vitejs/plugin-react";
import { type Connect, type Plugin, defineConfig, loadEnv } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";

/** Serves api/*.ts locally the way the host does in production. */
function api(): Plugin {
  const serve = (use: Connect.Server) => {
    Object.assign(process.env, loadEnv("", import.meta.dirname, ""), { ...process.env });
    use.use("/api", async (req, res) => {
      const name = /^\/(rpc|courier)$/.exec(req.url ?? "")?.[1];
      if (!name || req.method !== "POST") return void res.writeHead(404).end();
      let body = "";
      for await (const c of req) body += c;
      const { POST } = (await import(`${import.meta.dirname}/api/${name}.ts`)) as { POST: (r: Request) => Promise<Response> };
      const r = await POST(new Request("http://localhost/", { method: "POST", body }));
      res.writeHead(r.status, { "content-type": "application/json" }).end(await r.text());
    });
  };
  return { name: "api", configureServer: (s) => serve(s.middlewares), configurePreviewServer: (s) => serve(s.middlewares) };
}

/** The production headers, so a local preview fails where production would. The fork test adds its own service. */
const headers = Object.fromEntries((JSON.parse(readFileSync(`${import.meta.dirname}/vercel.json`, "utf8")) as { headers: { headers: { key: string; value: string }[] }[] }).headers[0]!.headers.map((h) => [h.key, h.value]));
if (process.env.VITE_ASP_URL) headers["Content-Security-Policy"] = headers["Content-Security-Policy"]!.replace("connect-src", `connect-src ${new URL(process.env.VITE_ASP_URL).origin}`);

export default defineConfig({
  preview: { headers },
  // The SDK's file storage is for Node only; the bundler still wants the module to exist.
  resolve: { alias: { "fs/promises": `${import.meta.dirname}/src/no-fs.ts` } },
  plugins: [react(), nodePolyfills({ globals: { Buffer: true, global: true, process: true } }), api()],
  build: { assetsInlineLimit: 0, target: "es2022", chunkSizeWarningLimit: 6000 },
});
