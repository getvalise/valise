import { describe, expect, it } from "vitest";
import {
  approvalChallenge,
  derToRaw,
  ES256,
  fromBase64Url,
  RS256,
  toBase64Url,
  verifyAssertion,
  verifyRegistration,
} from "~/auth/webauthn";
import { softwarePasskey } from "./software-authenticator";

// ADR-0023: the console's passkeys, verified on WebCrypto in workerd.

const site = {
  challenge: toBase64Url(new Uint8Array(32).fill(7)),
  origin: "https://app.valise.run",
  rpId: "app.valise.run",
};

describe("registration", () => {
  it("accepts a user-verified passkey for this site and keeps its key", async () => {
    const passkey = await softwarePasskey();
    const result = await verifyRegistration(await passkey.create(site), site);
    expect(result).toEqual({
      ok: true,
      credential: {
        credentialId: passkey.credentialId,
        publicKey: passkey.publicKey,
        algorithm: ES256,
        signCount: 0,
        transports: ["internal"],
      },
    });
  });

  it("refuses another challenge, origin, site, ceremony or an unverified person", async () => {
    const passkey = await softwarePasskey();
    const cases: [Promise<unknown>, string][] = [
      [
        verifyRegistration(
          await passkey.create({ ...site, challenge: "b3RoZXI" }),
          site,
        ),
        "challenge",
      ],
      [
        verifyRegistration(
          await passkey.create({ ...site, origin: "https://evil.example" }),
          site,
        ),
        "https://evil.example",
      ],
      [
        verifyRegistration(
          await passkey.create({ ...site, rpId: "evil.example" }),
          site,
        ),
        "not for app.valise.run",
      ],
      [
        verifyRegistration(await passkey.create(site, 0x01), site),
        "verify the person",
      ],
      [verifyRegistration(await passkey.create(site, 0x04), site), "touched"],
    ];
    for (const [result, reason] of cases) {
      expect(await result).toEqual({
        ok: false,
        error: expect.stringContaining(reason),
      });
    }
  });

  it("refuses an answer whose credential id is not the one it attests", async () => {
    const passkey = await softwarePasskey();
    const answer = await passkey.create(site);
    const result = await verifyRegistration(
      { ...answer, credentialId: toBase64Url(new Uint8Array(16)) },
      site,
    );
    expect(result).toEqual({
      ok: false,
      error: "the credential id does not match",
    });
  });

  it("refuses a key type it cannot verify", async () => {
    const passkey = await softwarePasskey();
    const answer = await passkey.create(site);
    const result = await verifyRegistration(
      { ...answer, publicKeyAlgorithm: -8 },
      site,
    );
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("ES256"),
    });
  });
});

describe("assertion", () => {
  const stored = async (algorithm = ES256, signCount = 0) => {
    const passkey = await softwarePasskey({ algorithm, signCount });
    return {
      passkey,
      credential: {
        publicKey: passkey.publicKey,
        algorithm,
        signCount,
      },
    };
  };

  it("verifies ES256 and RS256 signatures over this challenge", async () => {
    for (const algorithm of [ES256, RS256]) {
      const { passkey, credential } = await stored(algorithm);
      expect(
        await verifyAssertion(await passkey.get(site), credential, site),
      ).toEqual({ ok: true, signCount: 0 });
    }
  });

  it("refuses a signature by another key, or over other data", async () => {
    const { passkey, credential } = await stored();
    const other = await softwarePasskey();
    expect(
      await verifyAssertion(await other.get(site), credential, site),
    ).toEqual({ ok: false, error: "the passkey's signature does not verify" });
    const answer = await passkey.get(site);
    const tampered = fromBase64Url(answer.authenticatorData) as Uint8Array;
    tampered[33] = 9;
    expect(
      await verifyAssertion(
        { ...answer, authenticatorData: toBase64Url(tampered) },
        credential,
        site,
      ),
    ).toEqual({ ok: false, error: "the passkey's signature does not verify" });
  });

  it("refuses a create answer, another challenge, or no user verification", async () => {
    const { passkey, credential } = await stored();
    const cases: [object, string][] = [
      [await passkey.get(site, { type: "webauthn.create" }), "webauthn.get"],
      [await passkey.get({ ...site, challenge: "eA" }), "challenge"],
      [await passkey.get(site, { flags: 0x01 }), "verify the person"],
    ];
    for (const [answer, reason] of cases) {
      expect(
        await verifyAssertion(answer as never, credential, site),
      ).toMatchObject({ ok: false, error: expect.stringContaining(reason) });
    }
  });

  it("takes a counter that rises and refuses one that does not", async () => {
    const { passkey, credential } = await stored(ES256, 5);
    expect(
      await verifyAssertion(
        await passkey.get(site, { bump: 1 }),
        credential,
        site,
      ),
    ).toEqual({ ok: true, signCount: 6 });
    expect(
      await verifyAssertion(
        await passkey.get(site),
        { ...credential, signCount: 6 },
        site,
      ),
    ).toMatchObject({ ok: false, error: expect.stringContaining("counter") });
  });
});

describe("helpers", () => {
  it("binds an approval challenge to the nonce and the version hash", async () => {
    const nonce = new Uint8Array(32).fill(1);
    const a = await approvalChallenge(nonce, "a".repeat(64));
    const b = await approvalChallenge(nonce, "b".repeat(64));
    const c = await approvalChallenge(
      new Uint8Array(32).fill(2),
      "a".repeat(64),
    );
    expect(a).toHaveLength(32);
    expect(toBase64Url(a)).not.toBe(toBase64Url(b));
    expect(toBase64Url(a)).not.toBe(toBase64Url(c));
    await expect(approvalChallenge(nonce, "not a hash")).rejects.toThrow();
  });

  it("round-trips base64url and refuses anything else", () => {
    const bytes = Uint8Array.from({ length: 33 }, (_, index) => index * 7);
    expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes);
    expect(fromBase64Url("not base64url!")).toBeNull();
    expect(fromBase64Url(42)).toBeNull();
  });

  it("reads DER signatures with short and padded integers", () => {
    const r = new Uint8Array(32).fill(0x7f);
    const s = new Uint8Array(32).fill(0x80);
    const der = new Uint8Array([
      0x30,
      0x45,
      0x02,
      0x20,
      ...r,
      0x02,
      0x21,
      0x00,
      ...s,
    ]);
    expect(derToRaw(der)).toEqual(new Uint8Array([...r, ...s]));
    expect(derToRaw(new Uint8Array([0x31, 0x00]))).toBeNull();
  });
});
