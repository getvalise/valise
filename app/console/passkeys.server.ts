import {
  type AssertionInput,
  approvalChallenge,
  CHALLENGE_TTL_SECONDS,
  ES256,
  type RegistrationInput,
  RS256,
  toBase64Url,
  verifyAssertion,
  verifyRegistration,
} from "~/auth/webauthn";
import {
  decideRunnable,
  readHookFileText,
  readRunnableVersion,
} from "~/concepts/hook-runnables";
import {
  addPasskey,
  consumeChallenge,
  issueChallenge,
  listPasskeys,
  MAX_PASSKEYS,
  type Passkey,
  passkeyName,
  readPasskey,
  recordPasskeyUse,
} from "~/concepts/passkeys";

/**
 * The console's passkey ceremonies (ADR-0023). Each is two round trips: the
 * server issues a single-use challenge, the browser has the authenticator
 * answer it, and the server verifies the answer before it writes. Only the
 * console's cookie session reaches these, through `/passkeys`; no bearer
 * token or OAuth grant does.
 *
 * Registering the first passkey needs a sign-in younger than 5 minutes. Each
 * later one needs an existing passkey to vouch for it first. Approving a
 * hook version needs a user-verified assertion over a challenge bound to
 * that version's hash.
 */

/** How fresh a sign-in must be to register the first passkey. */
export const FRESH_SIGN_IN_SECONDS = 5 * 60;

export type Site = { origin: string; rpId: string };

export function siteOf(request: Request): Site {
  const url = new URL(request.url);
  return { origin: url.origin, rpId: url.hostname };
}

export type Ceremony = {
  db: D1Database;
  data: { DB: D1Database; BUNDLES: R2Bucket };
  userId: string;
  /** What the authenticator shows as the account. */
  userName: string;
  site: Site;
  /** When the console session was created, Unix seconds. */
  signedInAt: number | null;
  now: number;
};

export type Refusal = { ok: false; error: string; code: string };

const refuse = (code: string, error: string): Refusal => ({
  ok: false,
  code,
  error,
});

function descriptor(passkey: Passkey) {
  return {
    type: "public-key" as const,
    id: passkey.credentialId,
    transports: passkey.transports,
  };
}

/** `PublicKeyCredentialRequestOptions`, with binary fields as base64url. */
function requestOptions(
  site: Site,
  challenge: Uint8Array,
  passkeys: Passkey[],
) {
  return {
    challenge: toBase64Url(challenge),
    rpId: site.rpId,
    allowCredentials: passkeys.map(descriptor),
    userVerification: "required" as const,
    timeout: CHALLENGE_TTL_SECONDS * 1000,
  };
}

async function creationOptions(
  ceremony: Ceremony,
  challenge: Uint8Array,
  passkeys: Passkey[],
) {
  const userHandle = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(ceremony.userId),
    ),
  );
  return {
    challenge: toBase64Url(challenge),
    rp: { id: ceremony.site.rpId, name: "Valise" },
    user: {
      id: toBase64Url(userHandle),
      name: ceremony.userName,
      displayName: ceremony.userName,
    },
    pubKeyCredParams: [
      { type: "public-key" as const, alg: ES256 },
      { type: "public-key" as const, alg: RS256 },
    ],
    authenticatorSelection: {
      userVerification: "required" as const,
      residentKey: "preferred" as const,
    },
    attestation: "none" as const,
    excludeCredentials: passkeys.map(descriptor),
    timeout: CHALLENGE_TTL_SECONDS * 1000,
  };
}

async function issueRegistration(ceremony: Ceremony, passkeys: Passkey[]) {
  const { challengeId, nonce } = await issueChallenge(
    ceremony.db,
    ceremony.userId,
    "register",
    null,
    ceremony.now,
  );
  return {
    ok: true as const,
    step: "create" as const,
    challengeId,
    options: await creationOptions(ceremony, nonce, passkeys),
  };
}

/**
 * Starts adding a passkey: the creation options for the first one inside a
 * fresh sign-in, or a request for an existing passkey to vouch first.
 */
export async function beginRegistration(ceremony: Ceremony) {
  const passkeys = await listPasskeys(ceremony.db, ceremony.userId);
  if (passkeys.length >= MAX_PASSKEYS) {
    return refuse(
      "limit",
      `You have ${MAX_PASSKEYS} passkeys; remove one before adding another.`,
    );
  }
  if (passkeys.length === 0) {
    if (
      ceremony.signedInAt === null ||
      ceremony.now - ceremony.signedInAt > FRESH_SIGN_IN_SECONDS
    ) {
      return refuse(
        "stale-sign-in",
        "Your first passkey needs a sign-in less than 5 minutes old. Sign out, sign in again, and add it straight away.",
      );
    }
    return issueRegistration(ceremony, passkeys);
  }
  const { challengeId, nonce } = await issueChallenge(
    ceremony.db,
    ceremony.userId,
    "authorize",
    null,
    ceremony.now,
  );
  return {
    ok: true as const,
    step: "authorize" as const,
    challengeId,
    options: requestOptions(ceremony.site, nonce, passkeys),
  };
}

/** Checks one assertion against one of this person's passkeys. */
async function assertWith(
  ceremony: Ceremony,
  assertion: AssertionInput,
  challenge: Uint8Array,
): Promise<{ ok: true; passkey: Passkey; signCount: number } | Refusal> {
  const passkey =
    typeof assertion?.credentialId === "string"
      ? await readPasskey(ceremony.db, ceremony.userId, assertion.credentialId)
      : null;
  if (passkey === null) {
    return refuse("unknown-passkey", "That passkey is not one of yours here.");
  }
  const verified = await verifyAssertion(assertion, passkey, {
    challenge: toBase64Url(challenge),
    ...ceremony.site,
  });
  if (!verified.ok) return refuse("assertion", `Refused: ${verified.error}.`);
  return { ok: true, passkey, signCount: verified.signCount };
}

const EXPIRED = refuse(
  "challenge",
  "That request took longer than 5 minutes or was already used. Start again.",
);

/** An existing passkey vouched; issue the creation options. */
export async function authorizeRegistration(
  ceremony: Ceremony,
  challengeId: string,
  assertion: AssertionInput,
) {
  const challenge = await consumeChallenge(
    ceremony.db,
    ceremony.userId,
    challengeId,
    "authorize",
    ceremony.now,
  );
  if (challenge === null) return EXPIRED;
  const vouched = await assertWith(ceremony, assertion, challenge.nonce);
  if (!vouched.ok) return vouched;
  await recordPasskeyUse(
    ceremony.db,
    ceremony.userId,
    vouched.passkey.credentialId,
    vouched.signCount,
    vouched.passkey.signCount,
    ceremony.now,
  ).run();
  return issueRegistration(
    ceremony,
    await listPasskeys(ceremony.db, ceremony.userId),
  );
}

export async function finishRegistration(
  ceremony: Ceremony,
  challengeId: string,
  credential: RegistrationInput,
  name: unknown,
) {
  const challenge = await consumeChallenge(
    ceremony.db,
    ceremony.userId,
    challengeId,
    "register",
    ceremony.now,
  );
  if (challenge === null) return EXPIRED;
  if (typeof credential !== "object" || credential === null) {
    return refuse("registration", "The passkey's answer is missing.");
  }
  const verified = await verifyRegistration(credential, {
    challenge: toBase64Url(challenge.nonce),
    ...ceremony.site,
  });
  if (!verified.ok)
    return refuse("registration", `Refused: ${verified.error}.`);
  const added = await addPasskey(
    ceremony.db,
    ceremony.userId,
    verified.credential,
    passkeyName(name, ceremony.now),
    ceremony.now,
  );
  if (!added) return refuse("duplicate", "That passkey is already added.");
  return { ok: true as const };
}

/** Whether a version can be approved now, and why not. */
async function approvable(
  ceremony: Ceremony,
  versionHash: string,
): Promise<Refusal | null> {
  const version = await readRunnableVersion(
    ceremony.db,
    ceremony.userId,
    versionHash,
    ceremony.now,
  );
  if (version === null) return refuse("version", "No such version.");
  if (version.state !== "pending" && version.state !== "suspended") {
    return refuse(
      "state",
      `This version is ${version.state}; there is nothing to approve.`,
    );
  }
  const texts = await Promise.all(
    version.files.map((file) =>
      readHookFileText(ceremony.data, ceremony.userId, file),
    ),
  );
  if (texts.some((text) => text === null)) {
    return refuse(
      "unreadable",
      "A file of this version cannot be read, so it cannot be approved.",
    );
  }
  return null;
}

/** The request for a passkey assertion bound to one version's hash. */
export async function beginApproval(ceremony: Ceremony, versionHash: unknown) {
  if (typeof versionHash !== "string" || !/^[0-9a-f]{64}$/.test(versionHash)) {
    return refuse("version", "No such version.");
  }
  const passkeys = await listPasskeys(ceremony.db, ceremony.userId);
  if (passkeys.length === 0) {
    return refuse("no-passkey", "Add a passkey on Account first.");
  }
  const refused = await approvable(ceremony, versionHash);
  if (refused) return refused;
  const { challengeId, nonce } = await issueChallenge(
    ceremony.db,
    ceremony.userId,
    "approve",
    versionHash,
    ceremony.now,
  );
  return {
    ok: true as const,
    challengeId,
    options: requestOptions(
      ceremony.site,
      await approvalChallenge(nonce, versionHash),
      passkeys,
    ),
  };
}

/** Verifies the assertion and appends the approval, with the passkey's id. */
export async function finishApproval(
  ceremony: Ceremony,
  challengeId: string,
  versionHash: unknown,
  assertion: AssertionInput,
) {
  const challenge = await consumeChallenge(
    ceremony.db,
    ceremony.userId,
    challengeId,
    "approve",
    ceremony.now,
  );
  if (challenge === null) return EXPIRED;
  if (challenge.versionHash === null || challenge.versionHash !== versionHash) {
    return refuse("version", "That approval was for another version.");
  }
  const vouched = await assertWith(
    ceremony,
    assertion,
    await approvalChallenge(challenge.nonce, challenge.versionHash),
  );
  if (!vouched.ok) return vouched;
  const refused = await approvable(ceremony, challenge.versionHash);
  if (refused) return refused;
  const decided = await decideRunnable(
    ceremony.db,
    ceremony.userId,
    challenge.versionHash,
    "approved",
    {
      credentialId: vouched.passkey.credentialId,
      with: [
        recordPasskeyUse(
          ceremony.db,
          ceremony.userId,
          vouched.passkey.credentialId,
          vouched.signCount,
          vouched.passkey.signCount,
          ceremony.now,
        ),
      ],
    },
    ceremony.now,
  );
  if (!decided.ok) return refuse("state", decided.error);
  return { ok: true as const, state: decided.version.state };
}
