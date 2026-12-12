import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import http from "node:http";
import {
  configPath,
  readConfig,
  withConfigLock,
  writeConfig,
} from "./config.mjs";

/**
 * One OAuth sign-in per machine, the way an MCP client does it: register a
 * public client with a loopback redirect, send the person to the consent
 * page, catch the code on 127.0.0.1, exchange it with PKCE. The grant asks
 * for `search:read transcripts:write transcripts:read telemetry:write
 * hooks:exec` and the consent page grants exactly that (ADR-0022), so the
 * refresh token on this machine can send and read transcripts, send
 * OpenTelemetry (ADR-0024), fetch the owner's approved hooks (ADR-0023), and
 * nothing else. `valise login --write` also names `WRITE_SCOPES`.
 */

/**
 * This machine has no sign-in, or Valise refused the one it has. Only a new
 * `valise login` fixes it; any other error from the token endpoint does not.
 */
export class SignInNeeded extends Error {
  constructor(reason) {
    super(
      `${reason}; run \`valise login\`, or \`valise login --token -\` where no browser can open.`,
    );
    this.reason = reason;
  }
}

export const CLI_SCOPES =
  "search:read transcripts:write transcripts:read telemetry:write hooks:exec";
/**
 * What `valise login --write` adds, for `valise todo|memory|bookmark|upload`
 * on a machine with a browser (ADR-0022, amendment of 2026-12-07). The plain
 * sign-in still asks for none of it.
 */
export const WRITE_SCOPES =
  "todos:read todos:write memories:read memories:write sources:read sources:write assets:read assets:write docs:read docs:write";
const CLIENT_NAME = "Valise CLI";

/**
 * Sign this machine in. With `companion`, the same consent also grants a
 * second program on this computer, the Mac app (ADR-0028): it names its
 * client, its scopes and the S256 challenge of a verifier only it holds. The
 * companion's client is registered on the same loopback redirect, the
 * consent page shows both, and one Allow returns both codes. The engine keeps
 * its own grant and returns the companion's code, which only the companion's
 * verifier can exchange, so each program refreshes only its own grant.
 */
export async function login({
  origin,
  openBrowser = open,
  companion,
  write = false,
} = {}) {
  const scopes = write ? `${CLI_SCOPES} ${WRITE_SCOPES}` : CLI_SCOPES;
  const config = readConfig();
  if (origin) config.origin = origin;
  const base = config.origin.replace(/\/+$/, "");
  const { server, port } = await listen();
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  try {
    const client = await registerClient(base, redirectUri, CLIENT_NAME);
    const other = companion
      ? await registerClient(base, redirectUri, companion.name)
      : null;
    const verifier = base64url(randomBytes(32));
    const state = base64url(randomBytes(16));
    const authorize = new URL(`${base}/authorize`);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: redirectUri,
      scope: scopes,
      resource: `${base}/mcp`,
      code_challenge: base64url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
      state,
      ...(other
        ? {
            companion_client_id: other.client_id,
            companion_scope: companion.scope,
            companion_code_challenge: companion.challenge,
          }
        : {}),
    }).toString();
    const programs = other
      ? `the Valise CLI and ${companion.name}`
      : "the Valise CLI";
    process.stderr.write(
      `Open this page to allow ${programs} on ${config.device}:\n${authorize.href}\n`,
    );
    openBrowser(authorize.href);
    const { code, companionCode } = await waitForCode(server, state, {
      companion: Boolean(other),
      done: `${other ? `Valise CLI and ${companion.name} are` : "Valise CLI is"} signed in. You can close this tab.`,
    });
    const token = await exchange(base, {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: client.client_id,
      code_verifier: verifier,
      resource: `${base}/mcp`,
    });
    config.auth = {
      client_id: client.client_id,
      redirect_uri: redirectUri,
      access_token: token.access_token,
      refresh_token: token.refresh_token,
      expires_at: Date.now() + (token.expires_in ?? 3600) * 1000,
      scope: token.scope ?? scopes,
    };
    const file = await withConfigLock(() => writeConfig(config));
    return {
      file,
      scope: config.auth.scope,
      device: config.device,
      companion: other
        ? {
            client_id: other.client_id,
            code: companionCode,
            redirect_uri: redirectUri,
            resource: `${base}/mcp`,
            origin: base,
          }
        : null,
    };
  } finally {
    server.close();
  }
}

/**
 * Sign this machine in with a bearer minted on the console's Connections
 * page, with no browser here: the person mints it on any device, and it
 * reaches this machine on stdin (ADR-0022, amendment of 2026-12-07). It is
 * checked once against `/mcp` and kept in cli.json like the OAuth grant. It
 * has no refresh token and no expiry; revoking it on Connections ends it. Its
 * scopes are what was ticked there, and the server enforces them per call:
 * nothing reports them to the CLI, so `scope` stays null.
 */
export async function loginWithToken({ origin, token, fetcher = fetch } = {}) {
  const value = String(token ?? "").trim();
  if (!/^vls_[A-Za-z0-9_-]{43}$/.test(value))
    throw new Error(
      "That is not a Valise token. Mint one on the console's Connections page; it starts with vls_.",
    );
  const config = readConfig();
  if (origin) config.origin = origin;
  const base = config.origin.replace(/\/+$/, "");
  const response = await fetcher(`${base}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${value}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }).catch((error) => {
    throw new Error(
      `Cannot reach ${base} (${error.cause?.code ?? error.message}). Check the connection and try again.`,
    );
  });
  if (response.status === 401)
    throw new Error(
      `${base} refused this token (401): it is revoked, mistyped, or from another Valise.`,
    );
  // 403 is a valid token without the scope tools/list wants; it is kept.
  if (!response.ok && response.status !== 403)
    throw new Error(
      `${base}/mcp answered ${response.status}; the token was not saved. Try again.`,
    );
  config.auth = { kind: "token", access_token: value, scope: null };
  const file = await withConfigLock(() => writeConfig(config));
  return { file, device: config.device, origin: base };
}

export function logout() {
  return withConfigLock(() => {
    const config = readConfig();
    config.auth = null;
    return writeConfig(config);
  });
}

/**
 * A refresh that has no answer by now fails, so the lock it holds is released
 * before `LOCK_STALE_MS` lets another process take it and refresh too.
 */
const REFRESH_TIMEOUT_MS = 20_000;

const live = (auth) =>
  Boolean(auth?.access_token) && auth.expires_at - Date.now() > 60_000;

/**
 * A live access token, refreshed when within a minute of expiry.
 *
 * The server rotates the refresh token on every use and keeps only the one
 * before it valid (workers-oauth-provider, `previousRefreshTokenId`). Two
 * processes that both spend refresh token A get B and C; C's arrival ends B,
 * and if the process holding B writes cli.json last, the machine is signed
 * out. So the refresh runs under `withConfigLock`: take the lock, read
 * cli.json again, use the token another process put there while this one
 * waited, and refresh only if it is still near expiry. The token still live
 * is returned without the lock. `login`, `loginWithToken` and `logout` write
 * under the same lock, so a refresh in flight cannot put the grant it started
 * with back over theirs.
 *
 * `config` is updated in place either way; callers read `config.auth` after.
 */
export async function accessToken(config = readConfig()) {
  const auth = config.auth;
  if (auth?.kind === "token" && auth.access_token) return auth.access_token;
  if (!auth?.refresh_token) throw new SignInNeeded("Not signed in");
  if (live(auth)) return auth.access_token;
  return withConfigLock(async () => {
    // What is saved wins over the caller's copy, which can only be older:
    // another process refreshed this grant, or a `valise login` replaced it.
    // A saved file without a sign-in is a `valise logout`, which a refresh
    // must not undo. Only a caller's config that was never saved, with no
    // file there at all, keeps its own.
    const saved = readConfig();
    if (!saved.auth && existsSync(configPath()))
      throw new SignInNeeded("Not signed in");
    const current = saved.auth ? saved : config;
    if (current.auth.kind !== "token" && !live(current.auth)) {
      if (!current.auth.refresh_token) throw new SignInNeeded("Not signed in");
      const base = current.origin.replace(/\/+$/, "");
      const token = await exchange(
        base,
        {
          grant_type: "refresh_token",
          refresh_token: current.auth.refresh_token,
          client_id: current.auth.client_id,
          resource: `${base}/mcp`,
        },
        { timeoutMs: REFRESH_TIMEOUT_MS },
      );
      current.auth = {
        ...current.auth,
        access_token: token.access_token,
        refresh_token: token.refresh_token ?? current.auth.refresh_token,
        expires_at: Date.now() + (token.expires_in ?? 3600) * 1000,
        scope: token.scope ?? current.auth.scope,
      };
      writeConfig(current);
    }
    config.auth = current.auth;
    return config.auth.access_token;
  });
}

async function registerClient(base, redirectUri, name) {
  const response = await fetch(`${base}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
    }),
  });
  if (!response.ok) {
    throw new Error(
      `${base}/register answered ${response.status}: ${await response.text()}`,
    );
  }
  return response.json();
}

async function exchange(base, form, { timeoutMs } = {}) {
  const response = await fetch(`${base}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
    signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
  }).catch((error) => {
    throw new Error(
      `Cannot reach ${base} (${error.cause?.code ?? error.message}). Check the connection and try again.`,
    );
  });
  const answer = await response.json().catch(() => null);
  const body = answer ?? {};
  if (response.ok && !answer?.access_token)
    throw new Error(`${base}/token answered 200 without a token. Try again.`);
  if (!response.ok) {
    const reason = body.error ?? response.status;
    if (reason === "invalid_client" || reason === "invalid_grant") {
      throw new SignInNeeded(
        `Valise no longer accepts this machine's sign-in (${reason})`,
      );
    }
    throw new Error(
      `${base}/token answered ${response.status}: ${JSON.stringify(body)}`,
    );
  }
  return body;
}

function listen() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, port: server.address().port }),
    );
  });
}

function waitForCode(server, state, { companion, done }) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("No authorization within 10 minutes.")),
      600_000,
    );
    server.on("request", (req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const error = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      const companionCode = url.searchParams.get("companion_code");
      if (
        url.searchParams.get("state") !== state ||
        !code ||
        (companion && !companionCode)
      ) {
        res
          .writeHead(400, { "content-type": "text/plain" })
          .end(`Sign-in failed: ${error ?? "no code"}.`);
        clearTimeout(timer);
        reject(
          new Error(
            `Consent did not return a code${error ? ` (${error})` : ""}.`,
          ),
        );
        return;
      }
      res.writeHead(200, { "content-type": "text/plain" }).end(done);
      clearTimeout(timer);
      resolve({ code, companionCode });
    });
  });
}

function open(url) {
  const command =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "start"
        : "xdg-open";
  try {
    spawn(command, [url], {
      stdio: "ignore",
      detached: true,
      shell: process.platform === "win32",
    }).unref();
  } catch {
    // The URL is already printed; the person can open it by hand.
  }
}

function base64url(buffer) {
  return Buffer.from(buffer)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
