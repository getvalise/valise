/**
 * WebAuthn verification for the console's passkeys (ADR-0023), on WebCrypto
 * alone. The browser sends what `PublicKeyCredential` already decodes:
 * `getAuthenticatorData()` and, at registration, `getPublicKey()` as SPKI
 * DER, so no CBOR parsing is needed here. Registration asks for no
 * attestation: what a passkey proves is that the person who registered it
 * (inside a fresh sign-in, or vouched for by an existing passkey) holds it.
 *
 * Every check a relying party makes is here: the ceremony type, the
 * challenge, the origin, the RP ID hash, user presence and user
 * verification, the signature over `authenticatorData ‖ SHA-256(clientData)`,
 * and a signature counter that never goes back.
 */

export const ES256 = -7;
export const RS256 = -257;
export const SUPPORTED_ALGORITHMS = [ES256, RS256] as const;
export const CHALLENGE_TTL_SECONDS = 5 * 60;

const FLAG_USER_PRESENT = 0x01;
const FLAG_USER_VERIFIED = 0x04;
const FLAG_ATTESTED_DATA = 0x40;

export function toBase64Url(bytes: Uint8Array | ArrayBuffer): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (const byte of view) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** Null for anything that is not base64url. */
export function fromBase64Url(text: unknown): Uint8Array | null {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const binary = atob(
      text.replace(/-/g, "+").replace(/_/g, "/") +
        "=".repeat((4 - (text.length % 4)) % 4),
    );
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes as BufferSource),
  );
}

function equal(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index++) diff |= a[index] ^ b[index];
  return diff === 0;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Fresh random bytes for a challenge's nonce. */
export function randomNonce(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

/**
 * The challenge an approval signs: SHA-256(nonce ‖ version hash bytes), so
 * the assertion names exactly the content on the page (ADR-0023).
 */
export async function approvalChallenge(
  nonce: Uint8Array,
  versionHash: string,
): Promise<Uint8Array> {
  if (!/^[0-9a-f]{64}$/.test(versionHash)) {
    throw new Error("A version hash is 64 lowercase hex characters.");
  }
  const hash = Uint8Array.from(versionHash.match(/../g) ?? [], (pair) =>
    Number.parseInt(pair, 16),
  );
  return sha256(concat(nonce, hash));
}

export type Expected = {
  /** base64url of the challenge the server issued. */
  challenge: string;
  /** The console's origin, e.g. `https://app.valise.run`. */
  origin: string;
  /** The RP ID, the origin's host name. */
  rpId: string;
};

type ClientData = { type: string; challenge: string; origin: string };

function readClientData(
  raw: Uint8Array,
  type: "webauthn.create" | "webauthn.get",
  expected: Expected,
): ClientData | string {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    return "the client data is not JSON";
  }
  if (parsed.type !== type) return `the ceremony is not ${type}`;
  if (parsed.challenge !== expected.challenge)
    return "the challenge is not the one this page was given";
  if (parsed.origin !== expected.origin)
    return `the passkey answered ${String(parsed.origin)}, not ${expected.origin}`;
  if (parsed.crossOrigin === true) return "the request came from another site";
  return parsed as ClientData;
}

export type AuthenticatorData = {
  rpIdHash: Uint8Array;
  flags: number;
  signCount: number;
  credentialId: Uint8Array | null;
};

export function parseAuthenticatorData(
  bytes: Uint8Array,
): AuthenticatorData | null {
  if (bytes.length < 37) return null;
  const flags = bytes[32];
  const signCount =
    ((bytes[33] << 24) | (bytes[34] << 16) | (bytes[35] << 8) | bytes[36]) >>>
    0;
  let credentialId: Uint8Array | null = null;
  if (flags & FLAG_ATTESTED_DATA) {
    // 16 bytes of AAGUID, then a two-byte length and the credential id.
    if (bytes.length < 55) return null;
    const length = (bytes[53] << 8) | bytes[54];
    if (bytes.length < 55 + length) return null;
    credentialId = bytes.slice(55, 55 + length);
  }
  return { rpIdHash: bytes.slice(0, 32), flags, signCount, credentialId };
}

async function checkAuthenticatorData(
  bytes: Uint8Array,
  rpId: string,
): Promise<AuthenticatorData | string> {
  const data = parseAuthenticatorData(bytes);
  if (data === null) return "the authenticator data is malformed";
  if (!equal(data.rpIdHash, await sha256(new TextEncoder().encode(rpId))))
    return `the passkey is not for ${rpId}`;
  if (!(data.flags & FLAG_USER_PRESENT)) return "no person touched the passkey";
  if (!(data.flags & FLAG_USER_VERIFIED))
    return "the passkey did not verify the person (PIN, fingerprint or face)";
  return data;
}

function importParameters(algorithm: number) {
  return algorithm === ES256
    ? {
        key: { name: "ECDSA", namedCurve: "P-256" },
        verify: { name: "ECDSA", hash: "SHA-256" },
      }
    : {
        key: { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        verify: { name: "RSASSA-PKCS1-v1_5" },
      };
}

async function importPublicKey(
  spki: Uint8Array,
  algorithm: number,
): Promise<CryptoKey | null> {
  if (!SUPPORTED_ALGORITHMS.includes(algorithm as -7 | -257)) return null;
  try {
    return await crypto.subtle.importKey(
      "spki",
      spki as BufferSource,
      importParameters(algorithm).key,
      false,
      ["verify"],
    );
  } catch {
    return null;
  }
}

/**
 * An ECDSA signature as WebAuthn sends it, ASN.1 DER `SEQUENCE { r, s }`,
 * as the fixed-width `r ‖ s` WebCrypto verifies. Null when malformed.
 */
export function derToRaw(der: Uint8Array, size = 32): Uint8Array | null {
  let offset = 0;
  if (der[offset++] !== 0x30) return null;
  let length = der[offset++];
  if (length & 0x80) offset += length & 0x7f;
  const out = new Uint8Array(size * 2);
  for (let part = 0; part < 2; part++) {
    if (der[offset++] !== 0x02) return null;
    length = der[offset++];
    if (length === undefined || offset + length > der.length) return null;
    let value = der.slice(offset, offset + length);
    offset += length;
    while (value.length > size && value[0] === 0) value = value.slice(1);
    if (value.length > size) return null;
    out.set(value, part * size + (size - value.length));
  }
  return out;
}

export type RegistrationInput = {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  publicKey: string;
  publicKeyAlgorithm: number;
  transports?: string[];
};

export type VerifiedCredential = {
  credentialId: string;
  publicKey: string;
  algorithm: number;
  signCount: number;
  transports: string[];
};

export async function verifyRegistration(
  input: RegistrationInput,
  expected: Expected,
): Promise<
  { ok: true; credential: VerifiedCredential } | { ok: false; error: string }
> {
  const clientData = fromBase64Url(input.clientDataJSON);
  const authData = fromBase64Url(input.authenticatorData);
  const publicKey = fromBase64Url(input.publicKey);
  const credentialId = fromBase64Url(input.credentialId);
  if (!clientData || !authData || !publicKey || !credentialId?.length)
    return { ok: false, error: "the passkey's answer is incomplete" };
  const client = readClientData(clientData, "webauthn.create", expected);
  if (typeof client === "string") return { ok: false, error: client };
  const data = await checkAuthenticatorData(authData, expected.rpId);
  if (typeof data === "string") return { ok: false, error: data };
  if (data.credentialId === null || !equal(data.credentialId, credentialId))
    return { ok: false, error: "the credential id does not match" };
  if ((await importPublicKey(publicKey, input.publicKeyAlgorithm)) === null)
    return {
      ok: false,
      error: "the passkey's key type is not supported (ES256 or RS256)",
    };
  return {
    ok: true,
    credential: {
      credentialId: input.credentialId,
      publicKey: input.publicKey,
      algorithm: input.publicKeyAlgorithm,
      signCount: data.signCount,
      transports: (Array.isArray(input.transports) ? input.transports : [])
        .filter((item) => typeof item === "string" && item.length <= 32)
        .slice(0, 8),
    },
  };
}

export type AssertionInput = {
  credentialId: string;
  clientDataJSON: string;
  authenticatorData: string;
  signature: string;
};

export async function verifyAssertion(
  input: AssertionInput,
  credential: { publicKey: string; algorithm: number; signCount: number },
  expected: Expected,
): Promise<{ ok: true; signCount: number } | { ok: false; error: string }> {
  const clientData = fromBase64Url(input.clientDataJSON);
  const authData = fromBase64Url(input.authenticatorData);
  const signature = fromBase64Url(input.signature);
  const spki = fromBase64Url(credential.publicKey);
  if (!clientData || !authData || !signature?.length || !spki)
    return { ok: false, error: "the passkey's answer is incomplete" };
  const client = readClientData(clientData, "webauthn.get", expected);
  if (typeof client === "string") return { ok: false, error: client };
  const data = await checkAuthenticatorData(authData, expected.rpId);
  if (typeof data === "string") return { ok: false, error: data };
  const key = await importPublicKey(spki, credential.algorithm);
  if (key === null) return { ok: false, error: "the stored key is unusable" };
  const signed = concat(authData, await sha256(clientData));
  const raw = credential.algorithm === ES256 ? derToRaw(signature) : signature;
  if (raw === null) return { ok: false, error: "the signature is malformed" };
  const valid = await crypto.subtle.verify(
    importParameters(credential.algorithm).verify,
    key,
    raw as BufferSource,
    signed as BufferSource,
  );
  if (!valid)
    return { ok: false, error: "the passkey's signature does not verify" };
  // A counter of 0 on both sides is a passkey that keeps none (synced ones).
  if (
    (data.signCount !== 0 || credential.signCount !== 0) &&
    data.signCount <= credential.signCount
  )
    return {
      ok: false,
      error: "the passkey's counter went backwards, the mark of a copied key",
    };
  return { ok: true, signCount: data.signCount };
}
