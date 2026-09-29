import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { Resend } from "resend";
import * as schema from "../db/schema";
import { requireUser } from "../middleware";
import type { Env } from "../env.d.ts";
import type { Variables } from "../middleware";

type AppEnv = { Bindings: Env; Variables: Variables };

export const betaRoute = new Hono<AppEnv>();

const answerSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    platforms: z.array(z.enum(["youtube", "shorts", "tiktok", "reels", "facebook", "other"])),
    link: z.string().trim().max(200).optional(),
    size: z.enum(["idea", "lt1k", "1k_10k", "10k_100k", "100k_plus"]),
    method: z.enum(["by_hand", "editor", "ai_tool", "not_started"]),
    genres: z
      .array(
        z.enum(["action", "power_fantasy", "murim", "romance", "drama", "horror", "comedy", "isekai", "other"]),
      )
      .min(1),
    volume: z.enum(["1_5", "5_20", "20_50", "50_plus"]),
    lang: z.enum(["en", "hi", "both", "other"]),
    langOther: z.string().trim().max(40).optional(),
    os: z.enum(["windows", "macos", "linux", "unsure"]),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict();
type Answers = z.infer<typeof answerSchema>;

// Best-effort send: never throws, never fails the caller. Kept local — auth.ts's
// OTP sender has different failure semantics (a failed OTP send should surface),
// so sharing one helper would need a throw/swallow flag for two callers.
async function sendOrLog(env: Env, opts: { to: string; subject: string; text: string }) {
  if (!env.RESEND_API_KEY) {
    console.log(`[dev] email to ${opts.to}: ${opts.subject}\n${opts.text}`);
    return;
  }
  try {
    const { error } = await new Resend(env.RESEND_API_KEY).emails.send({
      from: env.EMAIL_FROM,
      to: opts.to,
      subject: opts.subject,
      text: opts.text,
    });
    if (error) console.error("[beta] resend error", error);
  } catch (err) {
    console.error("[beta] resend failed", err);
  }
}

function formatAnswers(answers: Answers, email: string): string {
  return [
    `Name: ${answers.name}`,
    `Email: ${email}`,
    `Platforms: ${answers.platforms.length ? answers.platforms.join(", ") : "none"}`,
    `Channel link: ${answers.link ?? "none"}`,
    `Channel size: ${answers.size}`,
    `Current method: ${answers.method}`,
    `Genres: ${answers.genres.join(", ")}`,
    `Chapters/week: ${answers.volume}`,
    `Narration language: ${answers.lang}${answers.langOther ? ` (${answers.langOther})` : ""}`,
    `Computer: ${answers.os}`,
    `Notes: ${answers.notes ?? "none"}`,
  ].join("\n");
}

const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get("role") !== "admin") return c.json({ error: "forbidden" }, 403);
  return next();
});

betaRoute.post("/beta/applications", requireUser, async (c) => {
  const parsed = answerSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "invalid_body" }, 400);

  const db = c.get("db");
  const userId = c.get("userId");
  const [user] = await db.select().from(schema.user).where(eq(schema.user.id, userId)).limit(1);
  if (!user) return c.json({ error: "not_found" }, 404);

  const [existing] = await db
    .select({ status: schema.betaApplications.status })
    .from(schema.betaApplications)
    .where(eq(schema.betaApplications.userId, userId))
    .limit(1);
  const isFirstSubmit = !existing;
  const now = new Date();

  if (existing) {
    await db
      .update(schema.betaApplications)
      .set({ answers: parsed.data, updatedAt: now })
      .where(eq(schema.betaApplications.userId, userId));
  } else {
    await db.insert(schema.betaApplications).values({
      id: crypto.randomUUID(),
      userId,
      answers: parsed.data,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });
  }

  if (c.env.BETA_NOTIFY_TO) {
    const subjectVerb = isFirstSubmit ? "Beta application" : "Beta application updated";
    await sendOrLog(c.env, {
      to: c.env.BETA_NOTIFY_TO,
      subject: `${subjectVerb}: ${parsed.data.name}`,
      text: formatAnswers(parsed.data, user.email),
    });
  }
  if (isFirstSubmit) {
    await sendOrLog(c.env, {
      to: user.email,
      subject: "You're on the list",
      text: "Thanks for applying to the Narrator beta. We'll email you at this address if you're invited.",
    });
  }

  return c.json({ ok: true, status: existing?.status ?? "pending" });
});

betaRoute.get("/admin/beta", requireUser, requireAdmin, async (c) => {
  const rows = await c
    .get("db")
    .select({
      userId: schema.betaApplications.userId,
      email: schema.user.email,
      answers: schema.betaApplications.answers,
      status: schema.betaApplications.status,
      createdAt: schema.betaApplications.createdAt,
      updatedAt: schema.betaApplications.updatedAt,
    })
    .from(schema.betaApplications)
    .innerJoin(schema.user, eq(schema.user.id, schema.betaApplications.userId))
    .orderBy(desc(schema.betaApplications.createdAt));
  return c.json({ applications: rows });
});

betaRoute.post("/admin/beta/:userId/invite", requireUser, requireAdmin, async (c) => {
  const db = c.get("db");
  const targetUserId = c.req.param("userId");

  const [application] = await db
    .select()
    .from(schema.betaApplications)
    .where(eq(schema.betaApplications.userId, targetUserId))
    .limit(1);
  if (!application) return c.json({ error: "not_found" }, 404);
  const [user] = await db.select().from(schema.user).where(eq(schema.user.id, targetUserId)).limit(1);
  if (!user) return c.json({ error: "not_found" }, 404);

  const now = new Date();
  await db
    .update(schema.betaApplications)
    .set({ status: "invited", updatedAt: now })
    .where(eq(schema.betaApplications.userId, targetUserId));
  if (user.role !== "admin") {
    await db.update(schema.user).set({ role: "beta", updatedAt: now }).where(eq(schema.user.id, targetUserId));
  }

  const downloadLine = c.env.BETA_DOWNLOAD_URL
    ? `Download it here: ${c.env.BETA_DOWNLOAD_URL}`
    : "The download link follows in a separate email.";
  await sendOrLog(c.env, {
    to: user.email,
    subject: "You're in the Narrator beta",
    text: `You're in! ${downloadLine}`,
  });

  return c.json({ ok: true });
});
