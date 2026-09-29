"use client";

import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";

// narator-desktop is skipConsent, so a real user should never land here — but
// auth.ts must set a consentPage for any future third-party client, so this
// exists to not be a dead link. `authClient.oauth2.consent` maps to the
// oauth-provider plugin's POST /oauth2/consent; its onRequest hook attaches
// the page's oauth_query automatically (see apps/api/README.md).
export default function Consent() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function respond(accept: boolean) {
    setBusy(true);
    setError(null);
    const { data, error } = await authClient.oauth2.consent({ accept });
    if (error) {
      setError(error.message ?? "Something went wrong.");
      setBusy(false);
      return;
    }
    const url = (data as { url?: string } | null)?.url;
    if (url) window.location.assign(url);
    else setBusy(false);
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-4 text-center">
      <h1 className="font-serif text-2xl font-medium text-foreground">An app wants access to your account</h1>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex gap-3">
        <Button variant="outline" disabled={busy} onClick={() => respond(false)}>
          Deny
        </Button>
        <Button disabled={busy} onClick={() => respond(true)}>
          Approve
        </Button>
      </div>
    </main>
  );
}
