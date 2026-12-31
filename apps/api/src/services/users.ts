import { eq } from "drizzle-orm";
import * as schema from "../db/schema";
import type { Db } from "../db";

export async function getUser(db: Db, userId: string) {
  const [user] = await db.select().from(schema.user).where(eq(schema.user.id, userId)).limit(1);
  return user;
}

export async function getUserAuthState(db: Db, userId: string) {
  const [user] = await db
    .select({
      banned: schema.user.banned,
      banExpires: schema.user.banExpires,
      tokensRevokedAt: schema.user.tokensRevokedAt,
    })
    .from(schema.user)
    .where(eq(schema.user.id, userId))
    .limit(1);
  return user;
}

// FK `onDelete: cascade` on devices/audit_log/events/beta_applications clears the rest.
export async function deleteUser(db: Db, userId: string) {
  await db.delete(schema.user).where(eq(schema.user.id, userId));
}

// Revokes every web session and every desktop refresh/access token for this user.
// One batch = one transaction: a failure halfway must not leave some tokens alive.
export async function signOutEverywhere(db: Db, userId: string) {
  const now = new Date();
  await db.batch([
    db.delete(schema.session).where(eq(schema.session.userId, userId)),
    db.delete(schema.oauthRefreshToken).where(eq(schema.oauthRefreshToken.userId, userId)),
    db.delete(schema.oauthAccessToken).where(eq(schema.oauthAccessToken.userId, userId)),
    db.update(schema.user).set({ tokensRevokedAt: now }).where(eq(schema.user.id, userId)),
    db.insert(schema.auditLog).values({
      id: crypto.randomUUID(),
      userId,
      deviceId: null,
      kind: "logout",
      at: now,
      meta: { everywhere: true },
    }),
  ]);
}
