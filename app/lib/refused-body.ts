/** What a refused body may run past its route's limit and still be read. */
const SLACK_BYTES = 1024 * 1024;

/**
 * Reads and drops what is left of a refused body, up to 1 MiB past the
 * route's limit, then cancels. A response sent while the body is still unread
 * makes the runtime close the connection: the next request that reuses it
 * fails, and a sender still writing a large body can lose the answer. A body a
 * little over the limit is the common case. `read` is what the caller took
 * from the reader before it refused.
 */
export async function dropRefusedBody(
  body: ReadableStream<Uint8Array> | ReadableStreamDefaultReader | null,
  limit: number,
  read = 0,
): Promise<void> {
  if (body === null) return;
  const reader = "getReader" in body ? body.getReader() : body;
  for (let bytes = read; bytes <= limit + SLACK_BYTES; ) {
    const part = await reader.read();
    if (part.done) return;
    bytes += part.value.byteLength;
  }
  await reader.cancel();
}
