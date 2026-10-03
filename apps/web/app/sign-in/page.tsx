"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Turnstile, type TurnstileInstance } from "@marsidev/react-turnstile";
import { authClient } from "@/services/auth-client";
import { AuthShell } from "@/components/auth/AuthShell";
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
    const { error } = await authClient.emailOtp.sendVerificationOtp({ email, type: "sign-in" }, { headers: captchaHeaders() });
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
    const { data, error } = await authClient.signIn.emailOtp({ email, otp }, { headers: captchaHeaders() });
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
    <AuthShell
      title="Sign in"
      accent={step === "email" ? "to Narrator." : "Check your inbox."}
      caption={
        step === "email"
          ? "Beta testers only past this point. The narrator will pretend not to be watching."
          : "Six digits are dispatched. Somewhere, an inbox trembles."
      }
    >
      <div className="space-y-5">
        {step === "email" && (
          <>
            <Button
              type="button"
              variant="outline"
              className={`${FIELD} gap-2.5 font-bold`}
              disabled={busy || !captchaToken}
              onClick={continueWithGoogle}
            >
              <GoogleMark />
              Continue with Google
            </Button>

            <div className="flex items-center gap-3 text-xs text-faint">
              <div className="h-px flex-1 bg-border" />
              or
              <div className="h-px flex-1 bg-border" />
            </div>
          </>
        )}

        {step === "email" ? (
          <form className="space-y-3" onSubmit={sendCode}>
            <label htmlFor="email" className="sr-only">
              Email
            </label>
            <Input
              id="email"
              type="email"
              required
              autoComplete="email"
              placeholder="you@example.com"
              className={`${FIELD} px-4 text-base`}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <Button type="submit" className={PRIMARY} disabled={busy || !captchaToken}>
              Send code
            </Button>
          </form>
        ) : (
          <form className="space-y-3" onSubmit={verifyCode}>
            <p className="text-sm text-muted-foreground">
              We sent a 6-digit code to <span className="font-semibold text-foreground">{email}</span>. It expires in 5 minutes.
            </p>
            <label htmlFor="otp" className="sr-only">
              Code
            </label>
            <Input
              id="otp"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              placeholder="123456"
              className={`${FIELD} px-4 text-center font-mono text-2xl tracking-[0.4em]`}
              value={otp}
              onChange={(e) => setOtp(e.target.value)}
            />
            <Button type="submit" className={PRIMARY} disabled={busy || !captchaToken}>
              Verify
            </Button>
            <button
              type="button"
              className="w-full text-center text-sm font-semibold text-muted-foreground underline underline-offset-4 hover:text-foreground"
              onClick={() => {
                setStep("email");
                setOtp("");
                setError(null);
              }}
            >
              Use a different email
            </button>
          </form>
        )}

        {error && (
          <p role="alert" className="text-sm font-semibold text-destructive">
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

        <p className="text-center text-sm text-muted-foreground">
          No invite yet?{" "}
          <Link href="/beta" className="font-bold text-foreground underline underline-offset-4">
            Join the beta
          </Link>
        </p>
      </div>
    </AuthShell>
  );
}

const FIELD = "h-12 w-full rounded-xl border-input text-[15px]";
const PRIMARY =
  "h-12 w-full border-[1.5px] border-[#141414] bg-brand text-[15px] font-extrabold text-white shadow-[3px_3px_0_#141414] transition hover:-translate-x-px hover:-translate-y-px hover:bg-brand hover:shadow-[4px_4px_0_#141414]";

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="!size-[18px]" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.5 17.7 9.5 24 9.5z"
      />
      <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.7 6c4.5-4.2 6.9-10.3 6.9-17.7z" />
      <path
        fill="#FBBC05"
        d="M10.5 28.7A14.5 14.5 0 0 1 9.5 24c0-1.6.3-3.2.8-4.7l-7.9-6.1A24 24 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8l7.9-6.1z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.7-6c-2.1 1.4-4.9 2.3-8.2 2.3-6.3 0-11.6-4-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"
      />
    </svg>
  );
}
