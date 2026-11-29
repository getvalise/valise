import {
  CHALLENGE_TTL_SECONDS,
  fromBase64Url,
  randomNonce,
  toBase64Url,
  type VerifiedCredential,
} from "~/auth/webauthn";

/**
 * A person's passkeys and the single-use challenges their ceremonies sign
 * (ADR-0023). The ceremonies themselves, and who may start one, live in
 * `app/console/passkeys.server.ts`; this module only stores.
 */

export const MAX_PASSKEYS = 10;
export const MAX_PASSKEY_NAME = 60;
/** How long a new passkey is named in the startup brief. */
export const RECENT_PASSKEY_SECONDS = 7 * 24 * 60 * 60;

export type Passkey = {
  credentialId: string;
  name: string;
  publicKey: string;
  algorithm: number;
  signCount: number;
  transports: string[];
  createdAt: number;
  lastUsedAt: number | null;
};

type PasskeyRow = Omit<Passkey, "transports"> & {
  transportsJson: string | null;
};

const SELECT_PASSKEY = `SELECT credential_id AS credentialId, name,
  public_key AS publicKey, algorithm, sign_count AS signCount,
  transports_json AS transportsJson, created_at AS createdAt,
  last_used_at AS lastUsedAt FROM passkeys`;

function fromRow({ transportsJson, ...row }: PasskeyRow): Passkey {
  return {
    ...row,
    transports: transportsJson ? (JSON.parse(transportsJson) as string[]) : [],
  };
}

export async function listPasskeys(
  db: D1Database,
  userId: string,
): Promise<Passkey[]> {
  const { results } = await db
    .prepare(
      `${SELECT_PASSKEY} WHERE user_id = ? ORDER BY created_at, credential_id`,
    )
    .bind(userId)
    .all<PasskeyRow>();
  return results.map(fromRow);
}

export async function readPasskey(
  db: D1Database,
  userId: string,
  credentialId: string,
): Promise<Passkey | null> {
  const row = await db
    .prepare(`${SELECT_PASSKEY} WHERE user_id = ? AND credential_id = ?`)
    .bind(userId, credentialId)
    .first<PasskeyRow>();
  return row === null ? null : fromRow(row);
}

/** Passkeys added since `since`, newest first, for the startup brief. */
export async function recentPasskeys(
  db: D1Database,
  userId: string,
  since: number,
): Promise<{ name: string; createdAt: number }[]> {
  const { results } = await db
    .prepare(
      `SELECT name, created_at AS createdAt FROM passkeys
        WHERE user_id = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 3`,
    )
    .bind(userId, since)
    .all<{ name: string; createdAt: number }>();
  return results;
}

export function passkeyName(value: unknown, now: number): string {
  const name =
    typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (name) return name.slice(0, MAX_PASSKEY_NAME);
  return `Passkey added ${new Date(now * 1000).toISOString().slice(0, 10)}`;
}

/** Stores a verified credential; false when the id is already registered. */
export async function addPasskey(
  db: D1Database,
  userId: string,
  credential: VerifiedCredential,
  name: string,
  now: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO passkeys (credential_id, user_id, name, public_key, algorithm,
         sign_count, transports_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(credential_id) DO NOTHING`,
    )
    .bind(
      credential.credentialId,
      userId,
      name,
      credential.publicKey,
      credential.algorithm,
      credential.signCount,
      JSON.stringify(credential.transports),
      now,
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function removePasskey(
  db: D1Database,
  userId: string,
  credentialId: string,
): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM passkeys WHERE user_id = ? AND credential_id = ?")
    .bind(userId, credentialId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}

/**
 * Records a verified use. The counter only moves forward, so of two
 * assertions racing with the same counter only one lands.
 */
export function recordPasskeyUse(
  db: D1Database,
  userId: string,
  credentialId: string,
  signCount: number,
  previous: number,
  now: number,
): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE passkeys SET sign_count = ?, last_used_at = ?
        WHERE user_id = ? AND credential_id = ? AND sign_count = ?`,
    )
    .bind(signCount, now, userId, credentialId, previous);
}

export type ChallengePurpose = "register" | "authorize" | "approve";

export async function issueChallenge(
  db: D1Database,
  userId: string,
  purpose: ChallengePurpose,
  versionHash: string | null,
  now: number,
): Promise<{ challengeId: string; nonce: Uint8Array }> {
  const challengeId = `wch_${crypto.randomUUID()}`;
  const nonce = randomNonce();
  await db
    .prepare(
      `INSERT INTO webauthn_challenges (challenge_id, user_id, purpose, nonce,
         version_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      challengeId,
      userId,
      purpose,
      toBase64Url(nonce),
      versionHash,
      now,
      now + CHALLENGE_TTL_SECONDS,
    )
    .run();
  return { challengeId, nonce };
}

/**
 * Spends a challenge: it answers once, for its own user and purpose, within
 * its 5 minutes. Null when it was used, expired, or is someone else's.
 */
export async function consumeChallenge(
  db: D1Database,
  userId: string,
  challengeId: string,
  purpose: ChallengePurpose,
  now: number,
): Promise<{ nonce: Uint8Array; versionHash: string | null } | null> {
  const row = await db
    .prepare(
      `UPDATE webauthn_challenges SET used_at = ?1
        WHERE challenge_id = ?2 AND user_id = ?3 AND purpose = ?4
          AND used_at IS NULL AND expires_at > ?1
       RETURNING nonce, version_hash AS versionHash`,
    )
    .bind(now, challengeId, userId, purpose)
    .first<{ nonce: string; versionHash: string | null }>();
  if (row === null) return null;
  const nonce = fromBase64Url(row.nonce);
  return nonce === null ? null : { nonce, versionHash: row.versionHash };
}
