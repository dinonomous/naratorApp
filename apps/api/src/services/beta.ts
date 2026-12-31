import { and, desc, eq, isNull, lte, or } from "drizzle-orm";
import { z } from "zod";
import * as schema from "../db/schema";
import type { Db } from "../db";
import type { Env } from "../config/env";
import { renderMail, sendMail, type Mail } from "./mail";
import { getUser } from "./users";

export const answerSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    platforms: z.array(z.enum(["youtube", "shorts", "tiktok", "reels", "facebook", "other"])),
    link: z.string().trim().max(200).optional(),
    size: z.enum(["idea", "lt1k", "1k_10k", "10k_100k", "100k_plus"]),
    method: z.enum(["by_hand", "editor", "ai_tool", "not_started"]),
    genres: z.array(z.enum(["action", "power_fantasy", "murim", "romance", "drama", "horror", "comedy", "isekai", "other"])).min(1),
    volume: z.enum(["1_5", "5_20", "20_50", "50_plus"]),
    lang: z.enum(["en", "hi", "both", "other"]),
    langOther: z.string().trim().max(40).optional(),
    os: z.enum(["windows", "macos", "linux", "unsure"]),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict();
export type Answers = z.infer<typeof answerSchema>;

// Best-effort: a notification that fails to send must not fail the application itself.
const sendOrLog = (env: Env, mail: Mail) => sendMail(env, mail).catch((err) => console.error("[beta] mail failed", err));

function answerRows(answers: Answers, email: string): [string, string][] {
  return [
    ["Name", answers.name],
    ["Email", email],
    ["Platforms", answers.platforms.length ? answers.platforms.join(", ") : "none"],
    ["Channel link", answers.link ?? "none"],
    ["Channel size", answers.size],
    ["Current method", answers.method],
    ["Genres", answers.genres.join(", ")],
    ["Chapters/week", answers.volume],
    ["Narration language", `${answers.lang}${answers.langOther ? ` (${answers.langOther})` : ""}`],
    ["Computer", answers.os],
    ["Notes", answers.notes ?? "none"],
  ];
}

// Admin is emailed on first submit, then at most once per cooldown of changed updates.
export const BETA_UPDATE_NOTIFY_COOLDOWN_MS = 10 * 60 * 1000;

function sameAnswers(a: Answers, b: unknown): boolean {
  if (!b || typeof b !== "object" || Array.isArray(b)) return false;
  const key = (v: Record<string, unknown>) =>
    JSON.stringify(
      Object.keys(v)
        .sort()
        .map((k) => [k, v[k]]),
    );
  return key(a) === key(b as Record<string, unknown>);
}

// Creates or updates the caller's application; emails the admin on new/changed submits, and the applicant on first submit.
export async function submitApplication(db: Db, env: Env, userId: string, answers: Answers) {
  const user = await getUser(db, userId);
  if (!user) return { error: "not_found" } as const;

  const readExisting = async () =>
    (
      await db
        .select({
          status: schema.betaApplications.status,
          answers: schema.betaApplications.answers,
          notifiedAt: schema.betaApplications.notifiedAt,
        })
        .from(schema.betaApplications)
        .where(eq(schema.betaApplications.userId, userId))
        .limit(1)
    )[0];

  let existing = await readExisting();
  if (existing && sameAnswers(answers, existing.answers)) return { status: existing.status };

  const now = new Date();
  if (!existing) {
    // One concurrent first submit wins the insert; the loser falls through to the update path.
    const inserted = await db
      .insert(schema.betaApplications)
      .values({
        id: crypto.randomUUID(),
        userId,
        answers,
        status: "pending",
        createdAt: now,
        updatedAt: now,
        notifiedAt: now,
      })
      .onConflictDoNothing()
      .returning({ userId: schema.betaApplications.userId });
    if (inserted.length > 0) {
      await notifyAdmin(env, user, answers, "Beta application", "New application");
      await notifyApplicant(env, user, answers);
      return { status: "pending" };
    }
    existing = await readExisting();
    if (existing && sameAnswers(answers, existing.answers)) return { status: existing.status };
  }

  // Claim the update-notification slot atomically so concurrent updates send at most one email, and only
  // `notifiedAt` moves on a send (suppressed edits do not keep sliding the cooldown forward).
  const cutoff = new Date(now.getTime() - BETA_UPDATE_NOTIFY_COOLDOWN_MS);
  const claimed = await db
    .update(schema.betaApplications)
    .set({ answers, updatedAt: now, notifiedAt: now })
    .where(
      and(
        eq(schema.betaApplications.userId, userId),
        or(isNull(schema.betaApplications.notifiedAt), lte(schema.betaApplications.notifiedAt, cutoff)),
      ),
    )
    .returning({ userId: schema.betaApplications.userId });
  if (claimed.length === 0) {
    await db.update(schema.betaApplications).set({ answers, updatedAt: now }).where(eq(schema.betaApplications.userId, userId));
  } else {
    await notifyAdmin(env, user, answers, "Beta application updated", "Application updated");
  }
  return { status: existing?.status ?? "pending" };
}

async function notifyAdmin(env: Env, user: { email: string }, answers: Answers, subjectVerb: string, heading: string) {
  if (!env.BETA_NOTIFY_TO) return;
  await sendOrLog(env, {
    to: env.BETA_NOTIFY_TO,
    subject: `${subjectVerb}: ${answers.name}`,
    ...renderMail({
      preheader: `${answers.name} (${user.email}) applied to the beta.`,
      heading,
      accent: answers.name,
      rows: answerRows(answers, user.email),
      button: { label: "Review in admin", url: `${env.WEB_ORIGIN}/admin/beta` },
      footer: "Sent by the Narrator API when someone submits the beta form.",
    }),
  });
}

async function notifyApplicant(env: Env, user: { email: string }, answers: Answers) {
  await sendOrLog(env, {
    to: user.email,
    subject: "You're on the list",
    replyTo: env.BETA_NOTIFY_TO || undefined,
    ...renderMail({
      preheader: "Your application is in. Invites go out in small batches.",
      heading: "You're on",
      accent: "the list.",
      paragraphs: [
        `Hi ${answers.name}, thanks for applying to the Narrator closed beta.`,
        "Invites go out in small batches. If you're in one, we'll email you at this address. Got a question meanwhile? Just reply to this message.",
      ],
      caption: "The form is in. The applicant waits, bravely, by the inbox.",
      footer: "You're getting this because you applied to the Narrator beta at narrator.dineshwar.me.",
    }),
  });
}

export function listApplications(db: Db) {
  return db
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
}

// Marks the application invited, grants the `beta` role (admins keep theirs) and emails the download steps.
export async function inviteApplicant(db: Db, env: Env, targetUserId: string) {
  const [application] = await db.select().from(schema.betaApplications).where(eq(schema.betaApplications.userId, targetUserId)).limit(1);
  if (!application) return { error: "not_found" } as const;
  const user = await getUser(db, targetUserId);
  if (!user) return { error: "not_found" } as const;

  const now = new Date();
  const markInvited = db
    .update(schema.betaApplications)
    .set({ status: "invited", updatedAt: now })
    .where(eq(schema.betaApplications.userId, targetUserId));
  // Together or not at all: "invited" with role still "user" can't register a device.
  if (user.role === "admin") await markInvited;
  else await db.batch([markInvited, db.update(schema.user).set({ role: "beta", updatedAt: now }).where(eq(schema.user.id, targetUserId))]);

  await sendOrLog(env, {
    to: user.email,
    subject: "You're in the Narrator beta",
    replyTo: env.BETA_NOTIFY_TO || undefined,
    ...renderMail({
      preheader: "Your invite is here. Three steps to your first recap video.",
      heading: "You're in.",
      accent: "Chapter in, recap out.",
      paragraphs: ["Your application was accepted. Here's how to get going:"],
      steps: [
        env.BETA_DOWNLOAD_URL ? "Download and install the desktop app." : "The download link is coming shortly.",
        "Sign in with this email address.",
        "Add your own AI key in Settings, then drop in a chapter.",
      ],
      caption: "The gates open. Somewhere, a manhwa chapter gets very nervous.",
      button: env.BETA_DOWNLOAD_URL ? { label: "Download Narrator", url: env.BETA_DOWNLOAD_URL } : undefined,
      footer: "You're getting this because you applied to the Narrator beta at narrator.dineshwar.me.",
    }),
  });

  return { ok: true } as const;
}
