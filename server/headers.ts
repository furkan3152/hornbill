/** Sent with every response, in production and in the local preview, so a preview fails where production would. */
export const HEADERS: Record<string, string> = {
  // The prover starts its workers from blob: URLs. Only worker-src needs to allow that.
  "Content-Security-Policy": "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; media-src 'self'; connect-src 'self' https://api-v2.0xbow.io https://relayer-v2-prod-149184580131.us-east1.run.app https://li.quest; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), browsing-topics=()",
  // Wallets may open a window of their own, so popups keep working.
  "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Strict-Transport-Security": "max-age=31536000",
};
