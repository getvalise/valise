import { createExecutionContext, env, SELF } from "cloudflare:test";
import { RouterContextProvider } from "react-router";
import { afterEach, describe, expect, it } from "vitest";
import type { McpScope } from "~/auth/scopes";
import { MAX_ASSET_BYTES } from "~/concepts/assets";
import { MAX_PASTE_BYTES } from "~/concepts/source-paste";
import { mintBearerToken } from "~/concepts/tokens";
import { type ConsoleEnv, consoleContext } from "~/console/context.server";
import { MAX_BODY_BYTES as MAX_OTLP_BYTES } from "~/otel/receiver";
import { MAX_OBJECT_BYTES } from "~/r2/objects";
import { action as processAsset } from "~/routes/asset-process";
import { action as library } from "~/routes/library";
import { action as memories } from "~/routes/memories";
import { action as save } from "~/routes/save";
import { action as todos } from "~/routes/todos";
import { browserSession } from "./browser-session";
import { callMcp } from "./fixture-worker";

/**
 * A 413 sent while the request body is unread makes the runtime close the
 * connection, and the next request that reuses it fails. So each route that
 * refuses a body on its size reads one a little over the limit to its end.
 * `test/ui/refused-body.spec.ts` counts the dropped connections themselves.
 */

const ORIGIN = "http://localhost";
const MB = 1024 * 1024;

afterEach(async () => {
  for (const table of [
    "search_docs",
    "assets",
    "objects",
    "mcp_calls",
    "bearer_token_grants",
    "bearer_token_scopes",
    "bearer_tokens",
  ])
    await env.DB.prepare(`DELETE FROM ${table}`).run();
});

async function bearer(scope: McpScope) {
  const { token } = await mintBearerToken(
    { DB: env.DB, TOKEN_PEPPER: "local-test-token-pepper" },
    { userId: "local", label: "refused body", scopes: [scope] },
  );
  return {
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
}

type Answer = (request: Request) => Promise<Response>;

/** The console's own build is not in this suite, so its actions run directly. */
function action(
  run: (args: never) => Promise<unknown>,
  params: Record<string, string> = {},
): Answer {
  return async (request) => {
    const context = new RouterContextProvider();
    context.set(consoleContext, {
      env: {
        ...env,
        SESSION_SECRET: "local-test-session-secret",
      } as unknown as ConsoleEnv,
      ctx: createExecutionContext(),
    });
    request.headers.set("cookie", await browserSession());
    request.headers.set("origin", ORIGIN);
    const { init } = (await run({ context, request, params } as never).catch(
      (thrown: Response) => ({ init: { status: thrown.status } }),
    )) as { init: ResponseInit };
    return new Response(null, init);
  };
}

const worker: Answer = (request) => SELF.fetch(request);

const UPLOAD_BYTES = 10;

async function beginUpload() {
  const { value } = await callMcp("tools/call", {
    name: "upload_asset",
    arguments: {
      file_name: "a.txt",
      content_type: "text/plain",
      size: UPLOAD_BYTES,
    },
  });
  const { id, upload } = value.result.structuredContent as {
    id: string;
    upload: { url: string; headers?: Record<string, string> };
  };
  const { pathname, search } = new URL(upload.url);
  return {
    id: id.replace("asset:", ""),
    path: pathname + search,
    headers: upload.headers ?? {},
  };
}

/** Sends `size` bytes and reports how many of them the route read. */
async function send(
  answer: Answer,
  path: string,
  size: number,
  headers: Record<string, string> = {},
  { method = "POST", declared = true } = {},
) {
  let left = size;
  const bytes = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = Math.min(left, 64 * 1024);
      left -= chunk;
      controller.enqueue(new Uint8Array(chunk).fill(120));
      if (left === 0) controller.close();
    },
  });
  const response = await answer(
    new Request(new URL(path, ORIGIN), {
      method,
      headers: {
        ...headers,
        ...(declared ? { "content-length": String(size) } : {}),
      },
      body: bytes,
    }),
  );
  await response.text();
  return { status: response.status, read: size - left };
}

const refused = (size: number) => ({ status: 413, read: size });

describe("a refused body is read before the 413", () => {
  it.each([
    ["/todos", todos, MAX_OBJECT_BYTES + 64 * 1024],
    ["/memories", memories, MAX_OBJECT_BYTES + 64 * 1024],
    ["/library", library, MAX_ASSET_BYTES + 64 * 1024],
    ["/save", save, MAX_PASTE_BYTES + 64 * 1024],
  ])("%s", async (path, run, limit) => {
    const size = limit + MB / 2;
    expect(await send(action(run), path, size)).toEqual(refused(size));
  });

  it.each([
    ["/capture", "sources:write", MAX_PASTE_BYTES + 64 * 1024],
    ["/mcp/hooks/runs", "hooks:exec", 16 * 1024],
    ["/mcp/transcripts", "transcripts:write", 8 * MB],
    ["/mcp/otlp/v1/logs", "telemetry:write", MAX_OTLP_BYTES],
  ] as const)("%s", async (path, scope, limit) => {
    const size = limit + MB / 2;
    expect(await send(worker, path, size, await bearer(scope))).toEqual(
      refused(size),
    );
  });

  it("an asset upload, with and without a declared length", async () => {
    const { path, headers } = await beginUpload();
    const put = (size: number, declared: boolean) =>
      send(worker, path, size, headers, { method: "PUT", declared });
    const over = MAX_ASSET_BYTES + MB / 2;
    expect(await put(over, true)).toEqual(refused(over));
    expect(await put(MB / 2, false)).toEqual(refused(MB / 2));
  });

  it("a processing form, up to 1 MiB past the limit", async () => {
    const { id, path, headers } = await beginUpload();
    const put = await SELF.fetch(new URL(path, ORIGIN), {
      method: "PUT",
      headers,
      body: "x".repeat(UPLOAD_BYTES),
    });
    expect(put.status, await put.text()).toBe(200);
    const process = action(processAsset, { assetId: id });
    const size = 8192 + MB / 2;
    expect(await send(process, "/process", size)).toEqual(refused(size));
    const { status, read } = await send(process, "/process", 8 * MB);
    expect(status).toBe(413);
    expect(read).toBeGreaterThan(MB);
    expect(read).toBeLessThan(2 * MB);
  });
});
