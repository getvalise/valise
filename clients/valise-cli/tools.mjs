import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { accessToken } from "./auth.mjs";
import { readConfig } from "./config.mjs";

/**
 * Writes from the command line: to-dos, memories, bookmarks and files, through
 * the same `/mcp` tools every agent calls, so the server's checks, projection
 * writes and call log apply unchanged (ADR-0001, ADR-0006).
 *
 * The credential is `VALISE_TOKEN` when it is set: a bearer minted on the
 * console's Connections page with the scopes ticked there. That is how a
 * machine with no browser signs in, a cloud VM above all (ADR-0023,
 * "Credentials on each kind of machine"). Without it, the CLI's own sign-in:
 * a minted token saved by `valise login --token -`, or the OAuth grant, which
 * holds the write scopes only after `valise login --write` (ADR-0022,
 * amendments of 2026-12-07).
 */

const PROTOCOL = "2025-11-25";
const VERSION = "0.1.0";

/** Where to send, and a function that returns a live bearer. */
export function credentials(env = process.env) {
  const config = readConfig();
  const origin = (env.VALISE_ORIGIN || config.origin).replace(/\/+$/, "");
  if (env.VALISE_TOKEN) {
    const token = env.VALISE_TOKEN.trim();
    return { origin, source: "VALISE_TOKEN", token: async () => token };
  }
  return {
    origin,
    source:
      config.auth?.kind === "token" ? "This machine's token" : "valise login",
    token: () => accessToken(readConfig()),
  };
}

/** A refusal Valise gave in words, as opposed to a transport failure. */
export class ToolRefused extends Error {}

/** One tools/call; resolves to the tool's structured result. */
export async function callTool(name, args, { creds = credentials() } = {}) {
  const bearer = await creds.token();
  let response;
  try {
    response = await fetch(`${creds.origin}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": PROTOCOL,
        "user-agent": `valise-cli/${VERSION}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: {
            "io.modelcontextprotocol/clientInfo": {
              name: "valise-cli",
              version: VERSION,
            },
          },
        },
      }),
    });
  } catch (error) {
    throw new Error(
      `Cannot reach ${creds.origin} (${error.cause?.code ?? error.message}). On a cloud VM, allow this host in the environment's network access.`,
    );
  }
  const raw = await response.text();
  if (response.status === 401)
    throw new ToolRefused(
      creds.source === "VALISE_TOKEN"
        ? "Valise refused VALISE_TOKEN (401). Mint a new token on the console's Connections page."
        : "Valise refused this machine's sign-in (401). Mint a token on Connections and run `valise login --token -`, or run `valise login --write` where a browser can open.",
    );
  if (response.status === 403) {
    const scope = /scope="([^"]+)"/.exec(
      response.headers.get("www-authenticate") ?? "",
    )?.[1];
    throw new ToolRefused(
      `${creds.source} lacks the scope ${scope ?? `${name} needs`} (403). ${
        creds.source === "VALISE_TOKEN"
          ? "Mint a token on Connections with that scope ticked."
          : "Mint a token on Connections with that scope ticked and run `valise login --token -`, or run `valise login --write` where a browser can open. With the Valise app, Sign out and Sign in… from its menu does the same."
      }`,
    );
  }
  const envelope = parseEnvelope(raw);
  if (!response.ok || !envelope)
    throw new Error(
      `${creds.origin}/mcp answered ${response.status} to ${name}: ${raw.slice(0, 300)}`,
    );
  if (envelope.error)
    throw new ToolRefused(`${name}: ${envelope.error.message ?? "refused"}`);
  const result = envelope.result ?? {};
  const text = (result.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  if (result.isError) throw new ToolRefused(`${name}: ${text || "refused"}`);
  if (result.structuredContent) return result.structuredContent;
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

/** A JSON-RPC response, sent as JSON or as one server-sent event. */
function parseEnvelope(raw) {
  const data = raw
    .split("\n")
    .find((line) => line.startsWith("data:"))
    ?.slice("data:".length)
    .trim();
  try {
    return JSON.parse(data || raw);
  } catch {
    return null;
  }
}

const TYPES = {
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".json": "application/json",
  ".html": "text/html",
  ".htm": "text/html",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".epub": "application/epub+zip",
};

/**
 * One file into the Library: upload_asset, then the PUT to the URL it
 * returns, which answers with the stored asset. The URL is a credential for
 * this one file and is never printed.
 */
export async function uploadFile(file, fields = {}, { creds } = {}) {
  const creds_ = creds ?? credentials();
  const size = statSync(file).size;
  if (size < 1) throw new Error(`${file} is empty.`);
  const bytes = readFileSync(file);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const contentType = TYPES[path.extname(file).toLowerCase()];
  const begun = await callTool(
    "upload_asset",
    {
      file_name: path.basename(file),
      size,
      sha256,
      ...(contentType ? { content_type: contentType } : {}),
      ...fields,
    },
    { creds: creds_ },
  );
  const url = new URL(begun.upload?.url ?? "", creds_.origin);
  if (
    url.origin !== new URL(creds_.origin).origin ||
    begun.upload?.method !== "PUT"
  )
    throw new Error(
      `Valise returned an unexpected upload destination for ${file}. No bytes were sent.`,
    );
  const put = await fetch(url, {
    method: "PUT",
    headers: begun.upload.headers ?? {
      "content-type": contentType ?? "application/octet-stream",
    },
    body: bytes,
  });
  const stored = await put.json().catch(() => ({}));
  if (!put.ok)
    throw new ToolRefused(
      `The upload of ${file} failed (HTTP ${put.status})${stored.message ? `: ${stored.message}` : ""}.`,
    );
  return {
    id: begun.id,
    file_name: path.basename(file),
    size,
    state: stored.state ?? "ready",
    ...(begun.page_url ? { page_url: begun.page_url } : {}),
  };
}

/** The first `# heading` of a Markdown text, or null. */
export function firstHeading(text) {
  const match = /^#\s+(.+?)\s*#*\s*$/m.exec(text);
  return match ? match[1].trim() : null;
}
