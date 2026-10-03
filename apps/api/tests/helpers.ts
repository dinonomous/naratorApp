import { env } from "cloudflare:test";
import { drizzle } from "drizzle-orm/d1";
import { SignJWT, generateKeyPair, exportJWK, type JWK } from "jose";
import * as schema from "../src/db/schema";
import { __setJwksFetcherForTests } from "../src/middlewares/auth";

// Matches wrangler.toml [vars] (the source of truth for the pool-workers env).
export const API_ORIGIN = "http://localhost:8787";
export const ISSUER = `${API_ORIGIN}/api/auth`;

export const db = drizzle(env.DB, { schema });

type TestKey = { kid: string; jwk: JWK; privateKey: CryptoKey };
let keys: TestKey[] = [];

// The test-only JWKS seam (src/middlewares/auth.ts __setJwksFetcherForTests):
// avoids running the real Google/PKCE/consent flow just to mint one token.
// `keys` simulates the jwt plugin's JWKS row set, including key rotation —
// see rotateTestJwks().
export async function installTestJwks() {
  keys = [await makeKey("test-key-1")];
  __setJwksFetcherForTests(async () => ({ keys: keys.map((k) => k.jwk) }));
}

export function resetTestJwks() {
  __setJwksFetcherForTests(undefined);
  keys = [];
}

// Adds a second signing key without removing the first (mirrors the jwt
// plugin's grace-period rotation), and makes it the key signAccessToken uses.
export async function rotateTestJwks() {
  keys.push(await makeKey("test-key-2"));
}

async function makeKey(kid: string): Promise<TestKey> {
  const { privateKey, publicKey } = await generateKeyPair("EdDSA", { crv: "Ed25519", extractable: true });
  const jwk = await exportJWK(publicKey);
  jwk.kid = kid;
  jwk.alg = "EdDSA";
  return { kid, jwk, privateKey };
}

export async function signAccessToken(opts: { sub: string; expiresInSeconds?: number; issuedAtSecondsAgo?: number; role?: string }) {
  const key = keys.at(-1);
  if (!key) throw new Error("call installTestJwks() first");
  const now = Math.floor(Date.now() / 1000) - (opts.issuedAtSecondsAgo ?? 0);
  return new SignJWT(opts.role ? { [`${API_ORIGIN}/role`]: opts.role } : {})
    .setProtectedHeader({ alg: "EdDSA", kid: key.kid })
    .setSubject(opts.sub)
    .setIssuer(ISSUER)
    .setAudience(API_ORIGIN)
    .setIssuedAt(now)
    .setExpirationTime(now + (opts.expiresInSeconds ?? 900))
    .sign(key.privateKey);
}

export async function seedUser(id: string, email: string) {
  const now = new Date();
  await db.insert(schema.user).values({
    id,
    name: email,
    email,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  });
}

export async function seedDevice(opts: { id: string; userId: string; revoked?: boolean }) {
  const now = new Date();
  await db.insert(schema.devices).values({
    id: opts.id,
    userId: opts.userId,
    name: "Test Device",
    platform: "linux",
    arch: "x64",
    appVersion: "0.0.0",
    firstSeen: now,
    lastSeen: now,
    revokedAt: opts.revoked ? now : null,
  });
}
