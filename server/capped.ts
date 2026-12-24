/** Reads an answer to its end, but only so far. */
export async function capped(res: Response, most: number): Promise<string> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of res.body as ReadableStream<Uint8Array>) {
    size += part.length;
    if (size > most) throw new Error("answer too long");
    parts.push(part);
  }
  return Buffer.concat(parts).toString();
}
