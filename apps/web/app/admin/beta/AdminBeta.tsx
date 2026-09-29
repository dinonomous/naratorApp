"use client";

import { useEffect, useState } from "react";
import {
  langLabel,
  osLabel,
  platformLabel,
  sizeLabel,
  volumeLabel,
  STATUS_LABELS,
  type Answers,
  type Status,
} from "@/lib/beta";

const API_URL = process.env.NEXT_PUBLIC_API_URL;

type Application = {
  userId: string;
  email: string;
  answers: Answers;
  status: Status;
  createdAt: string;
  updatedAt: string;
};

type LoadState = "loading" | "unauthenticated" | "forbidden" | "ready" | "error";

// The channel link is applicant-supplied text, never proven to be a URL —
// render it as a link only once `new URL(...)` accepts it with an http(s)
// scheme; otherwise show it as plain text. Never dangerouslySetInnerHTML.
function safeHref(raw: string): string | null {
  const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const url = new URL(candidate);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

export function AdminBeta() {
  const [state, setState] = useState<LoadState>("loading");
  const [apps, setApps] = useState<Application[]>([]);
  const [invitingId, setInvitingId] = useState<string | null>(null);

  useEffect(() => {
    fetch(`${API_URL}/v1/admin/beta`, { credentials: "include" }).then((res) => {
      if (res.status === 401) return setState("unauthenticated");
      if (res.status === 403) return setState("forbidden");
      if (!res.ok) return setState("error");
      res.json().then((data: { applications: Application[] }) => {
        setApps(data.applications);
        setState("ready");
      });
    });
  }, []);

  async function invite(userId: string) {
    setInvitingId(userId);
    const res = await fetch(`${API_URL}/v1/admin/beta/${userId}/invite`, { method: "POST", credentials: "include" });
    setInvitingId(null);
    if (res.ok) {
      setApps((prev) => prev.map((a) => (a.userId === userId ? { ...a, status: "invited" } : a)));
    }
  }

  if (state === "loading") return null;

  if (state === "unauthenticated") {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-center">
        <h1 className="font-serif text-2xl font-medium text-foreground">Beta applications</h1>
        <p className="mt-4 text-muted-foreground">
          <a href="/sign-in" className="text-brand underline underline-offset-2">
            Sign in
          </a>{" "}
          to view this page.
        </p>
      </main>
    );
  }

  if (state === "forbidden") {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-center">
        <h1 className="font-serif text-2xl font-medium text-foreground">Beta applications</h1>
        <p className="mt-4 text-muted-foreground">Admins only.</p>
      </main>
    );
  }

  if (state === "error") {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-center">
        <p className="text-destructive">Couldn&apos;t load applications.</p>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-6xl px-4 py-16">
      <h1 className="font-serif text-3xl font-medium text-foreground">Beta applications</h1>
      <div className="mt-8 overflow-x-auto">
        <table className="w-full min-w-275 border-collapse text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th className="px-3 py-2">Date</th>
              <th className="px-3 py-2">Name</th>
              <th className="px-3 py-2">Email</th>
              <th className="px-3 py-2">Platforms</th>
              <th className="px-3 py-2">Channel link</th>
              <th className="px-3 py-2">Size</th>
              <th className="px-3 py-2">Volume</th>
              <th className="px-3 py-2">Language</th>
              <th className="px-3 py-2">OS</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody>
            {apps.map((a) => {
              const link = a.answers.link?.trim();
              const href = link ? safeHref(link) : null;
              const lang = a.answers.lang === "other" ? a.answers.langOther?.trim() || "other" : langLabel(a.answers.lang);
              return (
                <tr key={a.userId} className="border-b border-border align-top text-foreground">
                  <td className="px-3 py-2 whitespace-nowrap">{new Date(a.createdAt).toLocaleDateString()}</td>
                  <td className="px-3 py-2">{a.answers.name}</td>
                  <td className="px-3 py-2">{a.email}</td>
                  <td className="px-3 py-2">{a.answers.platforms.map(platformLabel).join(", ") || "—"}</td>
                  <td className="px-3 py-2 max-w-55 truncate">
                    {!link ? (
                      "—"
                    ) : href ? (
                      <a href={href} target="_blank" rel="noopener noreferrer" className="text-brand underline underline-offset-2">
                        {link}
                      </a>
                    ) : (
                      link
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{sizeLabel(a.answers.size)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{volumeLabel(a.answers.volume)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{lang}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{osLabel(a.answers.os)}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{STATUS_LABELS[a.status]}</td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    {a.status === "invited" ? null : (
                      <button
                        className="rounded-full border border-border px-3 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
                        disabled={invitingId === a.userId}
                        onClick={() => void invite(a.userId)}
                      >
                        Invite
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
            {apps.length === 0 && (
              <tr>
                <td colSpan={11} className="px-3 py-6 text-center text-muted-foreground">
                  No applications yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </main>
  );
}
