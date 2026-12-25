/**
 * The pieces of an answer as they arrive: only so many bytes, and only until `limit` is over.
 * Node can lose the limit that a fetch was given when it collects garbage between the
 * headers and the end of the answer. So whoever reads the answer watches the limit as well.
 */
export async function* pieces(body: ReadableStream<Uint8Array>, most: number, limit: AbortSignal) {
  const from = body.getReader();
  const stop = () => void from.cancel(limit.reason).catch(() => {});
  limit.addEventListener("abort", stop);
  let size = 0;
  try {
    for (;;) {
      limit.throwIfAborted();
      const { value, done } = await from.read();
      // What was cancelled looks like the end.
      limit.throwIfAborted();
      if (done) return;
      size += value.length;
      if (size > most) throw new Error("answer too long");
      yield value;
    }
  } finally {
    limit.removeEventListener("abort", stop);
    await from.cancel().catch(() => {});
  }
}

/** Reads an answer to its end. */
export async function capped(res: Response, most: number, limit: AbortSignal): Promise<string> {
  const parts: Uint8Array[] = [];
  for await (const part of pieces(res.body as ReadableStream<Uint8Array>, most, limit)) parts.push(part);
  return Buffer.concat(parts).toString();
}
