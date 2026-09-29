"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Turnstile, type TurnstileInstance } from "@marsidev/react-turnstile";
import { authClient } from "@/lib/auth-client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

// A redirect `url` means we're resuming an /oauth2/authorize; navigate there instead of showing signed-in state.
function resumeUrl(data: unknown): string | undefined {
  return (data as { url?: string } | null)?.url;
}

export default function SignIn() {
  const router = useRouter();
  const turnstileRef = useRef<TurnstileInstance>(null);
  const [step, setStep] = useState<"email" | "otp">("email");
  const [email, setEmail] = useState("");
  const [otp, setOtp] = useState("");
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function captchaHeaders() {
    return captchaToken ? { "x-captcha-response": captchaToken } : {};
  }

  // Turnstile tokens are single-use: drop ours so buttons wait for the fresh one.
  function resetCaptcha() {
    setCaptchaToken(null);
    turnstileRef.current?.reset();
  }

  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await authClient.emailOtp.sendVerificationOtp(
      { email, type: "sign-in" },
      { headers: captchaHeaders() },
    );
    resetCaptcha();
    setBusy(false);
    if (error) {
      setError(error.message ?? "Couldn't send the code.");
      return;
    }
    setStep("otp");
  }

  async function verifyCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { data, error } = await authClient.signIn.emailOtp(
      { email, otp },
      { headers: captchaHeaders() },
    );
    resetCaptcha();
    if (error) {
      setBusy(false);
      setError(error.message ?? "That code didn't work.");
      return;
    }
    const url = resumeUrl(data);
    if (url) window.location.assign(url);
    else router.push("/account");
  }

  async function continueWithGoogle() {
    setBusy(true);
    setError(null);
    const { error } = await authClient.signIn.social(
      { provider: "google", callbackURL: `${window.location.origin}/account` },
      { headers: captchaHeaders() },
    );
    if (error) {
      resetCaptcha();
      setBusy(false);
      setError(error.message ?? "Couldn't sign in with Google.");
    }
    // On success the browser navigates to Google; nothing left to do here.
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-4">
      <div className="w-full max-w-sm space-y-6">
        <h1 className="text-center font-serif text-2xl font-medium text-foreground">Sign in</h1>

        <Button
          type="button"
          variant="outline"
          className="w-full"
          disabled={busy || !captchaToken}
          onClick={continueWithGoogle}
        >
          Continue with Google
        </Button>

        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <div className="h-px flex-1 bg-border" />
          or
          <div className="h-px flex-1 bg-border" />
        </div>

        {step === "email" ? (
          <form className="space-y-3" onSubmit={sendCode}>
            <label htmlFor="email" className="sr-only">
              Email
            </label>
            <Input
              id="email"
              type="email"
              required
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <Button type="submit" className="w-full" disabled={busy || !captchaToken}>
              Send code
            </Button>
          </form>
        ) : (
          <form className="space-y-3" onSubmit={verifyCode}>
            <p className="text-sm text-muted-foreground">Enter the 6-digit code we sent to {email}.</p>
            <label htmlFor="otp" className="sr-only">
              Code
            </label>
            <Input
              id="otp"
              inputMode="numeric"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              placeholder="123456"
              value={otp}
              onChange={(e) => setOtp(e.target.value)}
            />
            <Button type="submit" className="w-full" disabled={busy || !captchaToken}>
              Verify
            </Button>
          </form>
        )}

        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}

        <Turnstile
          ref={turnstileRef}
          siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY!}
          onSuccess={setCaptchaToken}
          onExpire={() => setCaptchaToken(null)}
          options={{ size: "flexible" }}
        />
      </div>
    </main>
  );
}
