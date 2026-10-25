import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/AuthShell";

export const metadata: Metadata = { title: "Signed in", robots: { index: false, follow: false } };

export default function DesktopSignedIn() {
  return (
    <AuthShell
      title="You're signed in."
      accent="Back to the app."
      caption="The browser has done its part. You may close this tab, quietly, and return to your chapters."
    >
      <p className="text-muted-foreground">Return to Narrator on your computer to keep going.</p>
    </AuthShell>
  );
}
