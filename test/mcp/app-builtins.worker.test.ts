import {
  createExecutionContext,
  env,
  waitOnExecutionContext,
} from "cloudflare:test";
import { expect, it, vi } from "vitest";
import worker from "../../workers/app";

vi.mock("react-router", async (original) => ({
  ...(await original<typeof import("react-router")>()),
  createRequestHandler: () => () => new Response("console"),
}));

it("serves the first deployed request without touching tenant storage or scheduling builtin scans", async () => {
  const db = vi.spyOn(env.DB, "prepare").mockImplementation(() => {
    throw new Error("a health request must not read tenants");
  });
  try {
    for (let i = 0; i < 2; i++) {
      const ctx = createExecutionContext();
      const response = await worker.fetch(
        new Request("https://app.valise.run/health"),
        env,
        ctx,
      );
      expect(response.status).toBe(200);
      await waitOnExecutionContext(ctx);
    }
    expect(db).not.toHaveBeenCalled();
  } finally {
    db.mockRestore();
  }
});

it("answers OpenAI's domain challenge with the dashboard token, and 404 without one", async () => {
  const challenge = (vars: Partial<Env> & { OPENAI_APPS_CHALLENGE?: string }) =>
    worker.fetch(
      new Request("https://app.valise.run/.well-known/openai-apps-challenge"),
      { ...env, ...vars } as Env,
      createExecutionContext(),
    );
  const set = await challenge({ OPENAI_APPS_CHALLENGE: " tok-123\n" });
  expect(set.status).toBe(200);
  expect(set.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(await set.text()).toBe("tok-123");
  const unset = await challenge({ OPENAI_APPS_CHALLENGE: undefined });
  expect(unset.status).toBe(404);
});
