import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { jwt } from "better-auth/plugins/jwt";
import { admin } from "better-auth/plugins/admin";
import { emailOTP } from "better-auth/plugins/email-otp";
import { captcha } from "better-auth/plugins";
import { oauthProvider } from "@better-auth/oauth-provider";
import { eq } from "drizzle-orm";
import { renderMail, sendMail } from "./mail";
import * as schema from "../db/schema";
import { createDb } from "../db";
import type { Env } from "../config/env";

const DAY = 60 * 60 * 24;

// The access token is only a JWT (not opaque) when `resource=` matches a seeded oauthResource identifier (RFC 8707) — narator-desktop must send it on both /authorize and /token.
export function createAuth(env: Env) {
  const db = createDb(env.DB);

  return betterAuth({
    baseURL: env.API_ORIGIN,
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    database: drizzleAdapter(db, { provider: "sqlite", schema, transaction: false }),
    trustedOrigins: [env.WEB_ORIGIN],
    socialProviders: {
      google: {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
      },
    },
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      ...(env.COOKIE_DOMAIN ? { crossSubDomainCookies: { enabled: true, domain: env.COOKIE_DOMAIN } } : {}),
    },
    rateLimit: { enabled: true, storage: "database" },
    // admin.banUser revokes sessions but not oauth tokens, so this hook does it (the ban hook revokes OAuth tokens).
    databaseHooks: {
      user: {
        update: {
          after: async (updatedUser) => {
            if (updatedUser.banned !== true) return;
            const now = new Date();
            await db.batch([
              db.delete(schema.oauthRefreshToken).where(eq(schema.oauthRefreshToken.userId, updatedUser.id)),
              db.delete(schema.oauthAccessToken).where(eq(schema.oauthAccessToken.userId, updatedUser.id)),
              db.update(schema.user).set({ tokensRevokedAt: now }).where(eq(schema.user.id, updatedUser.id)),
            ]);
          },
        },
      },
    },
    plugins: [
      jwt({
        jwks: {
          keyPairConfig: { alg: "EdDSA" },
          // 30-day grace period keeps a 90-day-rotated key verifying tokens issued just before rotation.
          rotationInterval: 90 * DAY,
          gracePeriod: 30 * DAY,
        },
      }),
      oauthProvider({
        loginPage: `${env.WEB_ORIGIN}/sign-in`,
        // narator-desktop is skipConsent; required for a future third-party client.
        consentPage: `${env.WEB_ORIGIN}/consent`,
        // RFC 8707 resource indicator; its identifier is what desktop sends as `resource=` to get a JWT.
        resources: [{ identifier: env.API_ORIGIN, name: "narator-api" }],
        accessTokenExpiresIn: 15 * 60,
        refreshTokenExpiresIn: 30 * DAY,
        // 5 min grace: a desktop main process blocked or restarted mid-refresh may retry minutes later, and inside the
        // window the server replays the same response. Reuse after it revokes the whole refresh family.
        refreshTokenReuseInterval: 300,
        customAccessTokenClaims: ({ user }) => ({
          [`${env.API_ORIGIN}/plan`]: "free",
          [`${env.API_ORIGIN}/role`]: (user as { role?: string } | null)?.role ?? "user",
        }),
      }),
      emailOTP({
        otpLength: 6,
        expiresIn: 5 * 60,
        allowedAttempts: 3,
        sendVerificationOTP: async ({ email, otp }) => {
          // apps/web/e2e/otp.ts reads the code from this exact line.
          if (!env.RESEND_API_KEY) {
            console.log(`[dev] email OTP for ${email}: ${otp}`);
            return;
          }
          // Throws on a Resend error, so the user sees a failed send instead of waiting for a code.
          await sendMail(env, {
            to: email,
            subject: "Your Narrator code",
            ...renderMail({
              preheader: `${otp} is your Narrator sign-in code.`,
              heading: "Your code",
              accent: "is ready.",
              paragraphs: ["Enter it to sign in. It expires in 5 minutes."],
              code: otp,
              caption: "Six digits, five minutes. The clock has started. Not that anyone is counting.",
              footer:
                "You're getting this because someone asked to sign in to Narrator with this address. If that wasn't you, ignore this email.",
            }),
          });
        },
      }),
      captcha({
        provider: "cloudflare-turnstile",
        secretKey: env.TURNSTILE_SECRET_KEY,
        endpoints: ["/sign-in/social", "/sign-in/email-otp", "/email-otp/send-verification-otp"],
      }),
      admin(),
    ],
  });
}

export type Auth = ReturnType<typeof createAuth>;
