"use client";

import { useState } from "react";
import { authClient } from "@/services/auth-client";
import { AuthShell } from "@/components/auth/AuthShell";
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
    <AuthShell title="An app wants" accent="your account.">
      {error && <p className="mb-3 text-sm font-semibold text-destructive">{error}</p>}
      <div className="flex gap-3">
        <Button variant="outline" disabled={busy} onClick={() => respond(false)}>
          Deny
        </Button>
        <Button disabled={busy} onClick={() => respond(true)}>
          Approve
        </Button>
      </div>
    </AuthShell>
  );
}
