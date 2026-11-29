import { ES256, RS256, toBase64Url } from "~/auth/webauthn";

/**
 * A passkey in software, for tests: it answers `navigator.credentials`
 * ceremonies the way a platform authenticator does, as the browser hands
 * them to the server (`getAuthenticatorData()`, `getPublicKey()`), with
 * flags and a counter the test can set.
 */

const encoder = new TextEncoder();

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes as BufferSource),
  );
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

/** `r ‖ s` as ASN.1 DER, the form WebAuthn carries ECDSA signatures in. */
function rawToDer(raw: Uint8Array): Uint8Array {
  const integer = (bytes: Uint8Array) => {
    let value = bytes;
    while (value.length > 1 && value[0] === 0 && !(value[1] & 0x80))
      value = value.slice(1);
    if (value[0] & 0x80) value = concat(new Uint8Array([0]), value);
    return concat(new Uint8Array([0x02, value.length]), value);
  };
  const body = concat(integer(raw.slice(0, 32)), integer(raw.slice(32)));
  return concat(new Uint8Array([0x30, body.length]), body);
}

export type Ceremony = {
  challenge: string;
  origin: string;
  rpId: string;
};

export type SoftwareAuthenticator = Awaited<ReturnType<typeof softwarePasskey>>;

export async function softwarePasskey(
  options: { algorithm?: number; signCount?: number } = {},
) {
  const algorithm = options.algorithm ?? ES256;
  const keys = (await crypto.subtle.generateKey(
    algorithm === RS256
      ? {
          name: "RSASSA-PKCS1-v1_5",
          modulusLength: 2048,
          publicExponent: new Uint8Array([1, 0, 1]),
          hash: "SHA-256",
        }
      : { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const spki = new Uint8Array(
    (await crypto.subtle.exportKey("spki", keys.publicKey)) as ArrayBuffer,
  );
  const credentialId = crypto.getRandomValues(new Uint8Array(16));
  let counter = options.signCount ?? 0;

  async function authenticatorData(
    rpId: string,
    flags: number,
    attested: boolean,
  ) {
    const count = new Uint8Array(4);
    new DataView(count.buffer).setUint32(0, counter);
    const head = concat(
      await sha256(encoder.encode(rpId)),
      new Uint8Array([flags | (attested ? 0x40 : 0)]),
      count,
    );
    if (!attested) return head;
    const length = new Uint8Array([
      credentialId.length >> 8,
      credentialId.length & 0xff,
    ]);
    // AAGUID of zeros, the id, and a stand-in for the COSE key the server
    // never parses (it takes `getPublicKey()` instead).
    return concat(
      head,
      new Uint8Array(16),
      length,
      credentialId,
      new Uint8Array([0xa0]),
    );
  }

  return {
    credentialId: toBase64Url(credentialId),
    algorithm,
    publicKey: toBase64Url(spki),
    /** What `navigator.credentials.create` hands the page. */
    async create(ceremony: Ceremony, flags = 0x05) {
      const clientData = encoder.encode(
        JSON.stringify({
          type: "webauthn.create",
          challenge: ceremony.challenge,
          origin: ceremony.origin,
          crossOrigin: false,
        }),
      );
      return {
        credentialId: toBase64Url(credentialId),
        clientDataJSON: toBase64Url(clientData),
        authenticatorData: toBase64Url(
          await authenticatorData(ceremony.rpId, flags, true),
        ),
        publicKey: toBase64Url(spki),
        publicKeyAlgorithm: algorithm,
        transports: ["internal"],
      };
    },
    /** What `navigator.credentials.get` hands the page. */
    async get(
      ceremony: Ceremony,
      options: { flags?: number; type?: string; bump?: number } = {},
    ) {
      // A synced passkey keeps no counter (0 throughout); a hardware key
      // counts up by `bump` per use.
      counter += options.bump ?? 0;
      const clientData = encoder.encode(
        JSON.stringify({
          type: options.type ?? "webauthn.get",
          challenge: ceremony.challenge,
          origin: ceremony.origin,
          crossOrigin: false,
        }),
      );
      const authData = await authenticatorData(
        ceremony.rpId,
        options.flags ?? 0x05,
        false,
      );
      const signed = concat(authData, await sha256(clientData));
      const signature = new Uint8Array(
        await crypto.subtle.sign(
          algorithm === RS256
            ? { name: "RSASSA-PKCS1-v1_5" }
            : { name: "ECDSA", hash: "SHA-256" },
          keys.privateKey,
          signed as BufferSource,
        ),
      );
      return {
        credentialId: toBase64Url(credentialId),
        clientDataJSON: toBase64Url(clientData),
        authenticatorData: toBase64Url(authData),
        signature: toBase64Url(
          algorithm === RS256 ? signature : rawToDer(signature),
        ),
      };
    },
  };
}
