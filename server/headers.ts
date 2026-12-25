import { PUBLIC_NODES, RELAYER_URL } from "../src/core/config.ts";

/** Whom the page may talk to: this server, the public nodes, and the pool's relayer when money goes home in private. */
const TALKS_TO = ["'self'", RELAYER_URL, ...PUBLIC_NODES].join(" ");

/** Sent with everything but a refusal, in production and in the local preview, so a preview fails where production would. */
export const HEADERS: Record<string, string> = {
  // The page's own workers are files of this server. The prover starts more of them from blob: URLs, and the scenes play from such URLs once they are fetched.
  "Content-Security-Policy": `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; media-src 'self' blob:; connect-src ${TALKS_TO}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), browsing-topics=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Strict-Transport-Security": "max-age=31536000",
};
