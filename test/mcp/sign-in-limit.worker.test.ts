import {
  createExecutionContext,
  env,
  waitOnExecutionContext,
} from "cloudflare:test";
import { RouterContextProvider } from "react-router";
import { describe, expect, it, vi } from "vitest";
import {
  type ConsoleEnv,
  consoleContext,
  localRedirectPath,
} from "~/console/context.server";
import { signInAdmitted } from "~/lib/sign-in-limit.server";
import { action as login } from "~/routes/login";
import { action as resetPassword } from "~/routes/reset-password";

/** Cloudflare's simple limiter, without the clock. */
function limiter(limit: number) {
  const used = new Map<string, number>();
  return {
    limit: vi.fn(async ({ key }: { key: string }) => {
      const next = (used.get(key) ?? 0) + 1;
      used.set(key, next);
      return { success: next <= limit };
    }),
  };
}

const EMAIL = "sign-in-limit@example.com";

function attempt(path: string, fields: Record<string, string>, ip: string) {
  return new Request(`https://valise.test${path}`, {
    method: "POST",
    headers: { origin: "https://valise.test", "cf-connecting-ip": ip },
    body: new URLSearchParams(fields),
  });
}

/** Runs a route action with `LOGIN_LIMITER` and returns its status and error. */
async function run(
  action: typeof login | typeof resetPassword,
  request: Request,
  binding: ReturnType<typeof limiter>,
) {
  const ctx = createExecutionContext();
  const context = new RouterContextProvider();
  context.set(consoleContext, {
    env: { ...env, LOGIN_LIMITER: binding } as unknown as ConsoleEnv,
    ctx,
  });
  const result = (await action({
    context,
    request,
    params: { token: "none" },
  } as never)) as {
    data?: { error: string };
    init?: ResponseInit;
    error?: string;
  };
  await waitOnExecutionContext(ctx);
  return {
    status: result.init?.status ?? 200,
    error: result.data?.error ?? result.error,
  };
}

const failures = () =>
  env.DB.prepare(
    "SELECT COUNT(*) AS n FROM auth_events WHERE kind = 'console_login_failed' AND subject = ?",
  )
    .bind(EMAIL)
    .first<number>("n");

describe("password attempts from a signed-out browser (ADR-0016)", () => {
  it("refuses an email's next attempt from any address, and writes no row for it", async () => {
    const binding = limiter(2);
    const guess = (ip: string, email = EMAIL) =>
      run(login, attempt("/login", { email, password: "guess" }, ip), binding);
    expect((await guess("192.0.2.1")).error).toBe("Invalid credentials.");
    expect((await guess("192.0.2.2")).error).toBe("Invalid credentials.");
    expect(await guess("192.0.2.3", EMAIL.toUpperCase())).toEqual({
      status: 429,
      error: "Too many attempts. Try again in a minute.",
    });
    expect(await failures()).toBe(2);
  });

  it("limits one address across emails, and the reset form with it", async () => {
    const binding = limiter(2);
    const from = "198.51.100.7";
    for (const n of [1, 2])
      await run(
        login,
        attempt("/login", { email: `a${n}@x.test`, password: "p" }, from),
        binding,
      );
    const reset = attempt(
      "/reset-password/none",
      { password: "long-enough", confirm_password: "long-enough" },
      from,
    );
    expect((await run(resetPassword, reset, binding)).status).toBe(429);
  });

  it("counts an IPv6 /64 as one address and admits everyone unbound", async () => {
    const binding = limiter(1);
    const from = (ip: string) => attempt("/login", {}, ip);
    const admitted = (ip: string) =>
      signInAdmitted({ LOGIN_LIMITER: binding }, from(ip));
    expect(await admitted("2001:db8:0:7::1")).toBe(true);
    expect(await admitted("2001:db8::7:ffff:0:0:2")).toBe(false);
    expect(await admitted("2001:db8:0:8::1")).toBe(true);
    expect(await signInAdmitted({}, from("192.0.2.9"), EMAIL)).toBe(true);
  });
});

describe("the ?next= path", () => {
  it.each([
    "/\\evil.example",
    "/\t/evil.example",
    "/\n/evil.example",
    "//evil.example",
    "/.//evil.example",
    "/x/..//evil.example",
    "https://evil.example",
    "evil.example",
    "javascript:alert(1)",
    "",
    null,
  ])("refuses %j", (value) => {
    expect(localRedirectPath(value)).toBe("/todos");
  });

  it.each([
    "/library?q=duckdb#top",
    "/todos?open=todo%3Atdo_1",
    "/authorize?client_id=https%3A%2F%2Fclaude.ai%2Fx&redirect_uri=http%3A%2F%2Flocalhost%3A1%2Fcb",
  ])("keeps %j", (value) => {
    expect(localRedirectPath(value)).toBe(value);
  });
});
