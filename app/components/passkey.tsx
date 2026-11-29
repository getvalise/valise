import { useEffect, useState } from "react";
import { useRevalidator } from "react-router";

/**
 * The browser half of the console's passkey ceremonies (ADR-0023). Each
 * step posts JSON to `/passkeys`, which answers with options whose binary
 * fields are base64url; this turns them into `navigator.credentials` calls
 * and sends back what the authenticator answered. Nothing here decides
 * anything: the server verifies every answer.
 *
 * A passkey needs scripting and WebAuthn, so before hydration and without
 * either, the controls say so in a sentence instead of offering a button
 * that cannot work (P11).
 */

type Json = Record<string, unknown>;

/*
 * The repo compiles without the DOM lib, so the few WebAuthn shapes used
 * here are declared locally and read off `globalThis`.
 */
type Answer = {
  rawId: ArrayBuffer;
  response: {
    clientDataJSON: ArrayBuffer;
    authenticatorData?: ArrayBuffer;
    signature?: ArrayBuffer;
    getAuthenticatorData?: () => ArrayBuffer;
    getPublicKey?: () => ArrayBuffer | null;
    getPublicKeyAlgorithm?: () => number;
    getTransports?: () => string[];
  };
};
type Browser = {
  navigator: {
    credentials: {
      get: (options: { publicKey: unknown }) => Promise<Answer | null>;
      create: (options: { publicKey: unknown }) => Promise<Answer | null>;
    };
  };
  PublicKeyCredential?: unknown;
  AuthenticatorAttestationResponse?: { prototype: object };
};
const browser = () => globalThis as unknown as Browser;

function toBuffer(value: string): ArrayBuffer {
  const binary = atob(
    value.replace(/-/g, "+").replace(/_/g, "/") +
      "=".repeat((4 - (value.length % 4)) % 4),
  );
  return Uint8Array.from(binary, (char) => char.charCodeAt(0)).buffer;
}

function toBase64Url(buffer: ArrayBuffer | null): string {
  if (buffer === null) return "";
  let binary = "";
  for (const byte of new Uint8Array(buffer))
    binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

type Descriptor = { type: "public-key"; id: string; transports?: string[] };

function descriptors(list: unknown) {
  return ((list as Descriptor[] | undefined) ?? []).map((item) => ({
    ...item,
    id: toBuffer(item.id),
  }));
}

async function step(name: string, body: Json = {}): Promise<Json> {
  const response = await fetch("/passkeys", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ step: name, ...body }),
  });
  const answer = (await response.json().catch(() => null)) as Json | null;
  if (answer === null) throw new Error("Valise did not answer. Try again.");
  if (!answer.ok) throw new Error(String(answer.error ?? "Refused."));
  return answer;
}

async function assert(options: Json): Promise<Json> {
  const credential = await browser().navigator.credentials.get({
    publicKey: {
      ...options,
      challenge: toBuffer(String(options.challenge)),
      allowCredentials: descriptors(options.allowCredentials),
    },
  });
  if (credential === null) throw new Error("No passkey answered.");
  const { response } = credential;
  return {
    credentialId: toBase64Url(credential.rawId),
    clientDataJSON: toBase64Url(response.clientDataJSON),
    authenticatorData: toBase64Url(response.authenticatorData ?? null),
    signature: toBase64Url(response.signature ?? null),
  };
}

async function create(options: Json): Promise<Json> {
  const user = options.user as Json;
  const credential = await browser().navigator.credentials.create({
    publicKey: {
      ...options,
      challenge: toBuffer(String(options.challenge)),
      user: { ...user, id: toBuffer(String(user.id)) },
      excludeCredentials: descriptors(options.excludeCredentials),
    },
  });
  if (credential === null) throw new Error("No passkey was created.");
  const { response } = credential;
  return {
    credentialId: toBase64Url(credential.rawId),
    clientDataJSON: toBase64Url(response.clientDataJSON),
    authenticatorData: toBase64Url(response.getAuthenticatorData?.() ?? null),
    publicKey: toBase64Url(response.getPublicKey?.() ?? null),
    publicKeyAlgorithm: response.getPublicKeyAlgorithm?.(),
    transports: response.getTransports?.() ?? [],
  };
}

/** What went wrong, in the page's words; a closed prompt is not a failure. */
function reason(error: unknown, nothing: string): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError" || error.name === "AbortError")
      return `The passkey prompt was closed or timed out. ${nothing}`;
    if (error.name === "InvalidStateError")
      return "This device's passkey is already added.";
    return `${error.message} ${nothing}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Whether this browser can do the ceremonies; null until hydrated. */
export function usePasskeySupport(): boolean | null {
  const [supported, setSupported] = useState<boolean | null>(null);
  useEffect(() => {
    const { PublicKeyCredential, AuthenticatorAttestationResponse } = browser();
    setSupported(
      typeof PublicKeyCredential === "function" &&
        AuthenticatorAttestationResponse !== undefined &&
        "getPublicKey" in AuthenticatorAttestationResponse.prototype,
    );
  }, []);
  return supported;
}

type Status =
  | { kind: "idle" }
  | { kind: "working"; label: string }
  | { kind: "error"; message: string }
  | { kind: "done"; message: string };

export function AddPasskey() {
  const supported = usePasskeySupport();
  const revalidator = useRevalidator();
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [name, setName] = useState("");
  if (!supported) {
    return (
      <p className="muted">
        Adding a passkey needs JavaScript and a browser that supports passkeys.
      </p>
    );
  }
  async function add() {
    try {
      setStatus({ kind: "working", label: "Asking for the passkey…" });
      let begun = await step("register-begin");
      if (begun.step === "authorize") {
        setStatus({
          kind: "working",
          label: "Confirm with an existing passkey…",
        });
        begun = await step("register-authorize", {
          challengeId: begun.challengeId,
          assertion: await assert(begun.options as Json),
        });
        setStatus({ kind: "working", label: "Now create the new passkey…" });
      }
      const credential = await create(begun.options as Json);
      await step("register-finish", {
        challengeId: begun.challengeId,
        credential,
        name,
      });
      setName("");
      setStatus({ kind: "done", message: "Passkey added." });
      revalidator.revalidate();
    } catch (error) {
      setStatus({
        kind: "error",
        message: reason(error, "No passkey was added."),
      });
    }
  }
  const working = status.kind === "working";
  return (
    <div className="stack">
      <label className="field">
        <span>Name (optional)</span>
        <input
          maxLength={60}
          onChange={(event) => setName(event.target.value)}
          placeholder="This laptop"
          value={name}
        />
      </label>
      <div className="row">
        <button disabled={working} onClick={add} type="button">
          {working ? status.label : "Add a passkey"}
        </button>
      </div>
      {status.kind === "error" ? <p role="alert">{status.message}</p> : null}
      {status.kind === "done" ? <p role="status">{status.message}</p> : null}
    </div>
  );
}

export function ApproveWithPasskey({
  versionHash,
  label = "Approve with passkey",
}: {
  versionHash: string;
  label?: string;
}) {
  const supported = usePasskeySupport();
  const revalidator = useRevalidator();
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  if (!supported) {
    return (
      <p className="muted">
        Approving needs a passkey, which needs JavaScript and a browser that
        supports passkeys. Reject and Revoke work without either.
      </p>
    );
  }
  async function approve() {
    try {
      setStatus({ kind: "working", label: "Waiting for your passkey…" });
      const begun = await step("approve-begin", { versionHash });
      const assertion = await assert(begun.options as Json);
      setStatus({ kind: "working", label: "Approving…" });
      await step("approve-finish", {
        challengeId: begun.challengeId,
        versionHash,
        assertion,
      });
      setStatus({
        kind: "done",
        message: "Approved. It runs from each machine's next session.",
      });
      revalidator.revalidate();
    } catch (error) {
      setStatus({
        kind: "error",
        message: reason(error, "Nothing was approved."),
      });
      revalidator.revalidate();
    }
  }
  const working = status.kind === "working";
  return (
    <>
      <button disabled={working} onClick={approve} type="button">
        {working ? status.label : label}
      </button>
      {status.kind === "error" ? <p role="alert">{status.message}</p> : null}
      {status.kind === "done" ? <p role="status">{status.message}</p> : null}
    </>
  );
}
