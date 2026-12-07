import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import { readConfig, writeConfig } from "./config.mjs";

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
    super(`${reason}; run \`valise login\`.`);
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
  "todos:read todos:write memories:read memories:write sources:read sources:write assets:read assets:write";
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
    const file = writeConfig(config);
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

export function logout() {
  const config = readConfig();
  config.auth = null;
  return writeConfig(config);
}

/** A live access token, refreshed when within a minute of expiry. */
export async function accessToken(config = readConfig()) {
  const auth = config.auth;
  if (!auth?.refresh_token) throw new SignInNeeded("Not signed in");
  if (auth.access_token && auth.expires_at - Date.now() > 60_000) {
    return auth.access_token;
  }
  const base = config.origin.replace(/\/+$/, "");
  const token = await exchange(base, {
    grant_type: "refresh_token",
    refresh_token: auth.refresh_token,
    client_id: auth.client_id,
    resource: `${base}/mcp`,
  });
  config.auth = {
    ...auth,
    access_token: token.access_token,
    refresh_token: token.refresh_token ?? auth.refresh_token,
    expires_at: Date.now() + (token.expires_in ?? 3600) * 1000,
    scope: token.scope ?? auth.scope,
  };
  writeConfig(config);
  return config.auth.access_token;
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

async function exchange(base, form) {
  const response = await fetch(`${base}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  }).catch((error) => {
    throw new Error(
      `Cannot reach ${base} (${error.cause?.code ?? error.message}). Check the connection and try again.`,
    );
  });
  const body = await response.json().catch(() => ({}));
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
