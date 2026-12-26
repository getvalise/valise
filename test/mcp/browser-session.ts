import { env } from "cloudflare:test";
import { createSessionCookie } from "~/lib/auth.server";

/** The cookie of a browser signed in as `userId`, the owner by default. */
export async function browserSession(userId = "local"): Promise<string> {
  const cookie = await createSessionCookie(
    { DB: env.DB, SESSION_SECRET: "local-test-session-secret" },
    new Request("http://localhost/login"),
    userId,
  );
  return cookie.split(";")[0];
}
