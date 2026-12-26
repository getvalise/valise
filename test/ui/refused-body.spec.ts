import { readFile } from "node:fs/promises";
import { request as http } from "node:http";
import { join } from "node:path";
import { addDocuments, showView } from "./fixtures/library";
import { expect, goto, test } from "./fixtures/session";

/**
 * A 413 sent while the request body is unread closes the connection it came in
 * on. Under `wrangler dev` that is the proxy's pooled connection to the Worker,
 * so the next request through the proxy fails, and wrangler retries a GET and
 * logs it. `test/mcp/refused-body.worker.test.ts` holds the byte counts of
 * every route; this holds the connection for the console's.
 */

const MB = 1024 * 1024;

test("a form refused for its size leaves the connection usable", async ({
  page,
  server,
  baseURL,
}) => {
  await goto(page, "/library", true);
  const upload = await addDocuments(page);
  const title = `Refused forms ${crypto.randomUUID()}`;
  await upload.getByLabel(/^File, up to/).setInputFiles({
    name: "notes.bin",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("notes"),
  });
  await upload.getByLabel("Title", { exact: true }).fill(title);
  await upload.getByRole("button", { name: "Upload", exact: true }).click();
  await showView(page, "Documents");
  const ref = await page
    .locator(".library-item", {
      has: page.getByRole("heading", { name: title, exact: true }),
    })
    .locator('input[name="id"]')
    .first()
    .inputValue();

  const origin = new URL(baseURL ?? "").origin;
  const headers = {
    origin,
    cookie: (await page.context().cookies())
      .map(({ name, value }) => `${name}=${value}`)
      .join("; "),
    "content-type": "application/x-www-form-urlencoded",
  };
  /** One request on its own connection to the proxy; the status it got. */
  const send = (method: string, path: string, size = 0) =>
    new Promise<number | string>((done) => {
      const sent = http(
        new URL(path, origin),
        {
          method,
          agent: false,
          headers: { ...headers, "content-length": size },
        },
        (response) => {
          response.resume();
          response.on("end", () => done(response.statusCode ?? 0));
        },
      );
      sent.on("error", (error) => done(error.message));
      sent.end(Buffer.alloc(size, "x"));
    });
  const logged = async (text: string) =>
    (await readFile(join(server.state, `wrangler-${server.port}.log`), "utf8"))
      .split("\n")
      .filter((line) => line.includes(text)).length;
  const DROPPED = "after a dropped connection to the UserWorker";

  const process = `/library/${ref.replace("asset:", "")}/process`;
  for (const [path, size, times] of [
    [process, 9000, 10],
    [process, MB / 2, 10],
    ["/save", 3.2 * MB, 3],
    ["/todos", 10.2 * MB, 3],
    ["/memories", 10.2 * MB, 3],
    ["/library", 25.2 * MB, 3],
  ] as const) {
    const dropped = await logged(DROPPED);
    const served = await logged("GET /health 200");
    for (let sent = 0; sent < times; sent += 1) {
      expect(await send("POST", path, Math.round(size)), path).toBe(413);
      expect(await send("GET", "/health"), path).toBe(200);
    }
    // The log is written behind the answers; it holds every GET first.
    await expect
      .poll(() => logged("GET /health 200"))
      .toBeGreaterThanOrEqual(served + times);
    expect(await logged(DROPPED), path).toBe(dropped);
  }
});
