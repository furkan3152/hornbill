import { ASP_URL, PUBLIC_NODES, RELAYER_URL } from "../src/core/config.ts";

/** Whom the page may talk to: this server, the pool's index and relayer, and the public nodes. */
const TALKS_TO = ["'self'", ASP_URL, RELAYER_URL, ...PUBLIC_NODES].join(" ");

/** Sent with every response, in production and in the local preview, so a preview fails where production would. */
export const HEADERS: Record<string, string> = {
  // The prover starts its workers from blob: URLs, and the scenes play from them once they are fetched.
  "Content-Security-Policy": `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src ${TALKS_TO}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), browsing-topics=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Strict-Transport-Security": "max-age=31536000",
};
