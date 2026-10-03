import type { Metadata } from "next";
import { Button } from "@/components/ui/button";
import { RELEASE_FEED as FEED, latestVersion } from "@/services/releases";

export const metadata: Metadata = {
  title: "Download Narrator",
  // Closed beta: the installers are public (useless without an invited account), but not advertised.
  robots: { index: false, follow: false },
};

export default async function Download() {
  const version = await latestVersion();

  return (
    <main className="mx-auto max-w-2xl px-4 py-16">
      <h1 className="font-serif text-3xl font-medium text-foreground">Download Narrator</h1>
      <p className="mt-2 text-muted-foreground">
        {version ? `Version ${version}. ` : ""}Sign in with the account your beta invite went to. The app updates itself after that.
      </p>

      <div className="mt-8 flex flex-wrap gap-3">
        <Button asChild size="lg">
          <a href={`${FEED}/Narator-mac-arm64.dmg`}>macOS (Apple Silicon)</a>
        </Button>
        <Button asChild size="lg" variant="secondary">
          <a href={`${FEED}/Narator-win-x64.exe`}>Windows (64-bit)</a>
        </Button>
      </div>
      <p className="mt-3 text-sm text-muted-foreground">
        Needs macOS 13 or later on an Apple Silicon Mac, or Windows 10 or later. Intel Macs aren&apos;t supported yet.
      </p>

      <h2 className="mt-10 text-lg font-medium text-foreground">The first launch</h2>
      <p className="mt-2 text-muted-foreground">Beta builds aren&apos;t code-signed yet, so your computer will warn you once.</p>
      <ul className="mt-2 list-disc space-y-2 pl-5 text-muted-foreground">
        <li>
          <span className="text-foreground">macOS</span> says the app &ldquo;is damaged and can&apos;t be opened&rdquo;. It isn&apos;t;
          that&apos;s the quarantine flag on unsigned apps. Drag Narator to Applications, then run this once in Terminal:
          <pre className="mt-2 overflow-x-auto rounded-lg bg-muted px-3 py-2 font-mono text-sm text-foreground">
            xattr -cr /Applications/Narator.app
          </pre>
        </li>
        <li>
          <span className="text-foreground">Windows</span> shows &ldquo;Windows protected your PC&rdquo;. Click{" "}
          <span className="text-foreground">More info</span>, then <span className="text-foreground">Run anyway</span>.
        </li>
      </ul>

      <h2 className="mt-10 text-lg font-medium text-foreground">Updates</h2>
      <p className="mt-2 text-muted-foreground">
        On Windows, Narator downloads new versions in the background and asks you to restart. On macOS it tells you when a new version is
        out; download it here and replace the one in Applications. Your chapters and settings stay where they are.
      </p>
    </main>
  );
}
