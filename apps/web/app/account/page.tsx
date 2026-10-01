"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AuthShell } from "@/components/AuthShell";
import { Button } from "@/components/ui/button";

const API_URL = process.env.NEXT_PUBLIC_API_URL;

type Me = { email: string; plan: string; role: string };
type Device = { id: string; name: string; platform: string; lastSeen: string };

export default function Account() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch(`${API_URL}/v1/me`, { credentials: "include" }).then((res) => {
      if (res.status === 401) {
        router.replace("/sign-in");
        return;
      }
      res.json().then(setMe);
    });
    fetch(`${API_URL}/v1/devices`, { credentials: "include" })
      .then((res) => res.json())
      .then((body) => setDevices(body.devices));
  }, [router]);

  async function removeDevice(id: string) {
    setError(null);
    const res = await fetch(`${API_URL}/v1/devices/${id}`, { method: "DELETE", credentials: "include" });
    if (res.status === 429) {
      const body = (await res.json()) as { retryAfter: string };
      setError(`You can remove another device after ${new Date(body.retryAfter).toLocaleDateString(undefined, { dateStyle: "long" })}.`);
      return;
    }
    if (!res.ok) {
      setError("Couldn't remove that device.");
      return;
    }
    setDevices((prev) => prev?.filter((d) => d.id !== id) ?? null);
  }

  async function signOutEverywhere() {
    setBusy(true);
    await fetch(`${API_URL}/v1/me/sign-out-everywhere`, { method: "POST", credentials: "include" });
    router.replace("/sign-in");
  }

  async function deleteAccount() {
    if (!window.confirm("Delete your account? This can't be undone.")) return;
    setBusy(true);
    await fetch(`${API_URL}/v1/me`, { method: "DELETE", credentials: "include" });
    router.replace("/sign-in");
  }

  if (!me) return null;

  return (
    <AuthShell title="Your" accent="account." wide>
      <section>
        <p className="text-foreground">{me.email}</p>
        <p className="text-sm text-muted-foreground">{me.plan} plan</p>
        {(me.role === "beta" || me.role === "admin") && (
          <a href="/download" className="mt-2 inline-block text-sm text-brand underline underline-offset-2">
            Download the desktop app
          </a>
        )}
      </section>

      <section className="mt-8">
        <h2 className="text-lg font-medium text-foreground">Devices</h2>
        {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
        <ul className="mt-3 space-y-2">
          {devices?.map((d) => (
            <li key={d.id} className="flex items-center justify-between rounded-xl border border-border px-3 py-2">
              <div>
                <p className="text-sm text-foreground">{d.name}</p>
                <p className="text-xs text-muted-foreground">{d.platform}</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => removeDevice(d.id)}>
                Remove
              </Button>
            </li>
          ))}
          {devices?.length === 0 && <p className="text-sm text-muted-foreground">No devices yet.</p>}
        </ul>
      </section>

      <section className="mt-8 flex flex-col items-start gap-3">
        <Button variant="outline" disabled={busy} onClick={signOutEverywhere}>
          Sign out everywhere
        </Button>
        <Button variant="destructive" disabled={busy} onClick={deleteAccount}>
          Delete account
        </Button>
      </section>
    </AuthShell>
  );
}
