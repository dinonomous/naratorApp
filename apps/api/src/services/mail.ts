import { Resend } from "resend";
import type { Env } from "../config/env";

// One template for every mail the API sends, dressed like the homepage: warm table, white sheet,
// heavy headline, a cream narrator caption, a seal button. Sent as multipart (HTML + matching
// text): short plain-text-only mail from a young domain is what spam filters score worst.
// Table layout and inline styles only, because mail clients strip the rest; web fonts are not
// available there, so the display face falls back to Arial Black and the caption to Georgia.
type MailTemplate = {
  // Inbox preview line, hidden in the body.
  preheader: string;
  heading: string;
  // Second headline line, in the brand colour ("Chapter in. / Recap video out.").
  accent?: string;
  paragraphs?: string[];
  // Numbered list.
  steps?: string[];
  // Six digit sign-in code, drawn as boxes.
  code?: string;
  button?: { label: string; url: string };
  // The narrator's comment, in a manhua caption box.
  caption?: string;
  // Label/value pairs: the admin's view of an application.
  rows?: [string, string][];
  // Why the recipient got this; identifying ourselves is a deliverability signal.
  footer: string;
};

const INK = "#141414";
const SEAL = "#d2472a";
const LINE = "#e4e0d8";
const MUTED = "#6b675f";
const DISPLAY = "'Arial Black','Helvetica Neue',Arial,sans-serif";
const MONO = "Menlo,Consolas,'Courier New',monospace";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function renderMail(m: MailTemplate): { html: string; text: string } {
  const text = [
    [m.heading, m.accent].filter(Boolean).join(" "),
    ...(m.paragraphs ?? []),
    ...(m.steps ?? []).map((s, i) => `${i + 1}. ${s}`),
    ...(m.code ? [`Your code: ${m.code}`] : []),
    ...(m.button ? [`${m.button.label}: ${m.button.url}`] : []),
    ...(m.caption ? [`"${m.caption}" (The Riot, your narrator)`] : []),
    ...(m.rows ?? []).map(([k, v]) => `${k}: ${v}`),
    "--",
    m.footer,
  ].join("\n\n");

  const para = (s: string) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#3a3833">${esc(s)}</p>`;
  const step = (s: string, i: number) =>
    `<tr><td valign="top" style="padding:0 14px 12px 0"><div style="width:26px;height:26px;line-height:26px;text-align:center;border-radius:50%;background:${INK};color:#ffffff;font-size:13px;font-weight:700">${i + 1}</div></td><td valign="top" style="padding:2px 0 12px;font-size:16px;line-height:1.5;color:#3a3833">${esc(s)}</td></tr>`;
  const digit = (d: string) =>
    `<td style="padding:0 6px 0 0"><div style="width:44px;height:56px;line-height:56px;text-align:center;border:2px solid ${INK};border-radius:10px;background:#fbf7ec;font-family:${MONO};font-size:28px;font-weight:700;color:${INK}">${esc(d)}</div></td>`;
  const row = ([k, v]: [string, string]) =>
    `<tr><td valign="top" style="padding:10px 14px 10px 0;border-bottom:1px solid ${LINE};font-family:${MONO};font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${MUTED};white-space:nowrap">${esc(k)}</td><td valign="top" style="padding:9px 0;border-bottom:1px solid ${LINE};font-size:15px;line-height:1.45;color:${INK};white-space:pre-wrap">${esc(v)}</td></tr>`;

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(m.heading)}</title></head>
<body style="margin:0;padding:0;background:#f3f1ed;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:#f3f1ed">${esc(m.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f1ed"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td style="padding:0 8px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td><span style="display:inline-block;width:30px;height:30px;line-height:30px;text-align:center;background:${SEAL};color:#ffffff;border-radius:7px;font-family:${DISPLAY};font-size:16px;vertical-align:middle">N</span><span style="font-size:18px;font-weight:800;color:${INK};vertical-align:middle;padding-left:10px">Narrator</span></td>
<td align="right"><span style="font-family:${MONO};font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${SEAL};border:1.5px solid ${SEAL};border-radius:999px;padding:4px 10px">Closed beta</span></td>
</tr></table></td></tr>
<tr><td style="background:#ffffff;border-radius:24px;padding:40px 36px 32px">
<h1 style="margin:0 0 22px;font-family:${DISPLAY};font-weight:900;font-size:32px;line-height:1.05;letter-spacing:-1px;color:${INK}">${esc(m.heading)}${m.accent ? `<br><span style="color:${SEAL}">${esc(m.accent)}</span>` : ""}</h1>
${(m.paragraphs ?? []).map(para).join("\n")}
${m.steps?.length ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 12px">${m.steps.map(step).join("")}</table>` : ""}
${m.code ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:4px 0 24px"><tr>${[...m.code].map(digit).join("")}</tr></table>` : ""}
${m.button ? `<p style="margin:8px 0 28px"><a href="${esc(m.button.url)}" style="display:inline-block;padding:14px 28px;background:${SEAL};color:#ffffff;border:2px solid ${INK};border-radius:999px;box-shadow:3px 3px 0 ${INK};font-weight:800;font-size:16px;text-decoration:none">${esc(m.button.label)}</a></p>` : ""}
${m.rows?.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 8px;border-top:2px solid ${INK}">${m.rows.map(row).join("")}</table>` : ""}
${
  m.caption
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 0"><tr><td><span style="display:inline-block;background:${INK};color:#ffffff;font-family:${MONO};font-size:10px;letter-spacing:1.2px;text-transform:uppercase;padding:4px 10px">Narrated by the Riot</span></td></tr><tr><td style="background:#fbf7ec;border:2px solid ${INK};box-shadow:4px 4px 0 ${INK};padding:16px 18px;font-family:Georgia,'Times New Roman',serif;font-size:19px;line-height:1.45;color:${INK}">${esc(m.caption)}</td></tr></table>`
    : ""
}
</td></tr>
<tr><td style="padding:18px 16px 0;font-size:12px;line-height:1.6;color:#9d998f;text-align:center">${esc(m.footer)}</td></tr>
</table></td></tr></table></body></html>`;
  return { html, text };
}

export type Mail = { to: string; subject: string; html: string; text: string; replyTo?: string };

// Resend returns `{ error }` instead of throwing, so this turns it into a throw: callers decide
// whether a failed send matters. No key = dev mode, the mail is logged instead.
export async function sendMail(env: Env, mail: Mail) {
  if (!env.RESEND_API_KEY) {
    console.log(`[dev] email to ${mail.to}: ${mail.subject}\n${mail.text}`);
    return;
  }
  const { error } = await new Resend(env.RESEND_API_KEY).emails.send({
    from: env.EMAIL_FROM,
    // replyTo: a human-monitored Reply-To is a positive signal to spam filters (and lets an applicant answer).
    ...mail,
  });
  if (error) throw new Error(`resend: ${error.name}: ${error.message}`);
}
