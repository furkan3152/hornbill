/** Stands in for the program behind the test network: it says what it was asked. */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

if (process.env.COPY_FAILS) process.exit(1);
const server = createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/api/links") return void process.exit(1);
  if (req.headers["if-none-match"]) return void res.writeHead(304, { etag: "same" }).end();
  res.writeHead(200, { "x-snapshot-block": "7", "set-cookie": "a=b" }).end(JSON.stringify({ url: req.url, body, who: req.headers["cf-connecting-ip"] }));
});
server.listen(0, "127.0.0.1", () => process.send!({ port: (server.address() as AddressInfo).port, id: Date.now().toString(16).padStart(12, "0").slice(-12), chain: 2 ** 30 }));
process.on("disconnect", () => process.exit(0));
