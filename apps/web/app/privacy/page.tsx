import type { Metadata } from "next";
import { ContentPage, humanDate, prose } from "@/components/ContentPage";

const UPDATED = "2026-10-25";

export const metadata: Metadata = {
  title: "Privacy",
  description: "What Narrator collects, what it never collects, and how to opt out or delete your account.",
  alternates: { canonical: "/privacy" },
};

export default function Privacy() {
  return (
    <ContentPage>
      <h1 className={prose.h1}>Privacy</h1>
      <p className={prose.meta}>Last updated {humanDate(UPDATED)}</p>

      <h2 className="mt-8 text-lg font-medium text-foreground">What we collect by default</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        <li>App start: version, OS, architecture, GPU provider.</li>
        <li>Stage completed or failed: which stage, how long it took, counts, and the error class (never the error message).</li>
        <li>LLM call metadata: provider, model, tokens, cost, latency, and whether it succeeded.</li>
        <li>Account email, device name, platform and app version.</li>
        <li>IP address and country, for security (fraud and abuse detection).</li>
      </ul>

      <h2 className="mt-8 text-lg font-medium text-foreground">What we never collect</h2>
      <p className="mt-2 text-muted-foreground">
        Prompts, narration text, images, file paths, and series titles never leave your computer.
      </p>

      <h2 className="mt-8 text-lg font-medium text-foreground">Opting out</h2>
      <p className="mt-2 text-muted-foreground">Turn off the analytics switch in the desktop app&apos;s Settings page at any time.</p>

      <h2 className="mt-8 text-lg font-medium text-foreground">This website</h2>
      <p className="mt-2 text-muted-foreground">
        We use Vercel Web Analytics to count page views: which page, where the visit came from, and the country, browser and device type. It
        uses no cookies and doesn&apos;t identify you or follow you across other sites.
      </p>

      <h2 className="mt-8 text-lg font-medium text-foreground">Beta applications</h2>
      <p className="mt-2 text-muted-foreground">
        If you apply for the closed beta, we store your answers and your verified email to pick testers. Deleting your account deletes your
        application with it.
      </p>

      <h2 className="mt-8 text-lg font-medium text-foreground">Deleting your account</h2>
      <p className="mt-2 text-muted-foreground">
        Delete your account, and everything tied to it, from the{" "}
        <a href="/account" className="text-brand underline underline-offset-2">
          account page
        </a>
        .
      </p>
    </ContentPage>
  );
}
