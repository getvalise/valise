/**
 * The limit on password attempts from a signed-out browser: ten a minute per
 * address, and ten a minute per email whatever address they come from. It is
 * asked before the password is hashed or a failure is written, so a refused
 * attempt costs no PBKDF2 and no row. Cloudflare counts per location, so this
 * slows a guesser down rather than counting exactly. ADR-0016.
 */
export async function signInAdmitted(
  env: { LOGIN_LIMITER?: RateLimit },
  request: Request,
  email?: string,
): Promise<boolean> {
  if (!env.LOGIN_LIMITER) return true;
  const address = request.headers.get("cf-connecting-ip");
  if (address !== null) {
    const { success } = await env.LOGIN_LIMITER.limit({
      key: `address:${network(address)}`,
    });
    // An address over its limit does not use up the email's attempts too.
    if (!success) return false;
  }
  if (email === undefined) return true;
  const { success } = await env.LOGIN_LIMITER.limit({
    key: `email:${email.trim().toLowerCase()}`,
  });
  return success;
}

/** One person holds a whole IPv6 /64, so it counts as one address. */
function network(address: string): string {
  if (!address.includes(":")) return address;
  const [head, tail] = address.split("::");
  const groups = head.split(":");
  if (tail !== undefined) {
    const rest = tail === "" ? [] : tail.split(":");
    while (groups.length + rest.length < 8) groups.push("0");
    groups.push(...rest);
  }
  return groups
    .slice(0, 4)
    .map((group) => Number.parseInt(group || "0", 16).toString(16))
    .join(":");
}

/** What a refused attempt says, with the status and wait a client can read. */
export const TOO_MANY_ATTEMPTS = "Too many attempts. Try again in a minute.";
export const tooManyAttempts: ResponseInit = {
  status: 429,
  headers: { "retry-after": "60" },
};
