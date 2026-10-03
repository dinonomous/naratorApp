"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Turnstile, type TurnstileInstance } from "@marsidev/react-turnstile";
import { authClient } from "@/services/auth-client";
import { getMe } from "@/services/account";
import { submitApplication } from "@/services/beta";
import { cn } from "@/lib/utils";
import {
  GENRE_OPTIONS,
  LANG_OPTIONS,
  METHOD_OPTIONS,
  OS_OPTIONS,
  PLATFORM_OPTIONS,
  SIZE_OPTIONS,
  VOLUME_OPTIONS,
  genreLabel,
  langLabel,
  osLabel,
  platformLabel,
  type Answers,
  type Genre,
  type Lang,
  type Method,
  type Os,
  type Platform,
  type Size,
  type Status,
  type Volume,
} from "@/lib/beta";

type ChoiceField = "platforms" | "size" | "method" | "genres" | "volume" | "lang" | "os";

type ChoiceQuestion = {
  step: number;
  field: ChoiceField;
  multi: boolean;
  optional: boolean;
  title: string;
  help: string;
  options: { value: string; label: string }[];
};

const CHOICE_QUESTIONS: ChoiceQuestion[] = [
  {
    step: 4,
    field: "platforms",
    multi: true,
    optional: true,
    title: "Where will your recaps live?",
    help: "Pick as many as you like.",
    options: PLATFORM_OPTIONS,
  },
  {
    step: 5,
    field: "size",
    multi: false,
    optional: false,
    title: "How big is the channel right now?",
    help: "No wrong answers. Everyone starts at zero.",
    options: SIZE_OPTIONS,
  },
  {
    step: 6,
    field: "method",
    multi: false,
    optional: false,
    title: "How do you make recaps today?",
    help: "Be honest. We've seen the CapCut timelines.",
    options: METHOD_OPTIONS,
  },
  {
    step: 7,
    field: "genres",
    multi: true,
    optional: false,
    title: "What do you mostly recap?",
    help: "Pick your poison. As many as you like.",
    options: GENRE_OPTIONS,
  },
  {
    step: 8,
    field: "volume",
    multi: false,
    optional: false,
    title: "How many chapters a week do you want to push out?",
    help: "There's no limit on our side. We're just curious.",
    options: VOLUME_OPTIONS,
  },
  {
    step: 9,
    field: "lang",
    multi: false,
    optional: false,
    title: "What language will the narration be in?",
    help: "Narrator writes and voices English and Hindi today.",
    options: LANG_OPTIONS,
  },
  {
    step: 10,
    field: "os",
    multi: false,
    optional: false,
    title: "What will you run it on?",
    help: "We ship beta builds per system, so this helps us invite you sooner.",
    options: OS_OPTIONS,
  },
];

const QNUM: Record<number, number> = { 1: 1, 2: 2, 3: 2, 4: 3, 5: 4, 6: 5, 7: 6, 8: 7, 9: 8, 10: 9, 11: 10 };

type QuestionAnswers = {
  platforms: Platform[];
  link: string;
  size: Size | null;
  method: Method | null;
  genres: Genre[];
  volume: Volume | null;
  lang: Lang | null;
  langOther: string;
  os: Os | null;
  notes: string;
};

const INITIAL_ANSWERS: QuestionAnswers = {
  platforms: [],
  link: "",
  size: null,
  method: null,
  genres: [],
  volume: null,
  lang: null,
  langOther: "",
  os: null,
  notes: "",
};

function emailValid(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());
}

function summary(name: string, a: QuestionAnswers): string {
  const who = name.trim() || "You";
  const where = a.platforms.length ? a.platforms.map(platformLabel).join(" and ") : "wherever the mood takes them";
  const parts = [`${who} makes recaps for ${where}.`];
  if (a.genres.length) parts.push(`Mostly ${a.genres.map((g) => genreLabel(g).toLowerCase()).join(", ")}.`);
  if (a.volume) {
    const volumeText = { "1_5": "One to five", "5_20": "Five to twenty", "20_50": "Twenty to fifty", "50_plus": "Fifty or more" }[a.volume];
    parts.push(`${volumeText} chapters a week.`);
  }
  const langText = a.lang === "other" ? a.langOther.trim() || "another language" : a.lang ? langLabel(a.lang) : null;
  const osText = a.os && a.os !== "unsure" ? osLabel(a.os) : null;
  if (langText || osText) {
    parts.push(`${langText ? `In ${langText}` : "On"}${osText ? `${langText ? ", on " : " "}${osText}` : ""}.`);
  }
  return parts.join(" ");
}

export function BetaForm() {
  const rootRef = useRef<HTMLDivElement>(null);
  const okButtonRef = useRef<HTMLButtonElement>(null);
  const turnstileRef = useRef<TurnstileInstance>(null);
  const autoAdvance = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const nextRef = useRef<() => void>(() => {});

  const [step, setStep] = useState(0);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sentAt, setSentAt] = useState(0);
  const [answers, setAnswers] = useState<QuestionAnswers>(INITIAL_ANSWERS);
  const [error, setError] = useState("");
  const [signedIn, setSignedIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [captchaToken, setCaptchaToken] = useState<string | null>(null);
  const [secsLeft, setSecsLeft] = useState(0);

  // A returning visitor's session skips the email+code steps (docs/HOMEPAGE.md §7 stage 3).
  useEffect(() => {
    let cancelled = false;
    getMe()
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { email: string } | null) => {
        if (cancelled || !data) return;
        setSignedIn(true);
        setEmail(data.email);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // The OTP resend countdown ticks once a second while step 3 is showing;
  // Date.now() is read here (an effect), never during render.
  useEffect(() => {
    if (step !== 3) return;
    const tick = () => setSecsLeft(Math.max(0, 30 - Math.floor((Date.now() - sentAt) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [step, sentAt]);

  // Every step change moves focus to that step's primary input or first
  // option (docs/HOMEPAGE.md §7); the OK button is the fallback for a step
  // with neither (the signed-in email step).
  useEffect(() => {
    const el = rootRef.current?.querySelector<HTMLElement>("[data-autofocus]") ?? okButtonRef.current;
    el?.focus();
  }, [step]);

  useEffect(() => () => clearTimeout(autoAdvance.current), []);

  function captchaHeaders() {
    return captchaToken ? { "x-captcha-response": captchaToken } : {};
  }
  function resetCaptcha() {
    setCaptchaToken(null);
    turnstileRef.current?.reset();
  }

  function go(n: number) {
    clearTimeout(autoAdvance.current);
    setError("");
    setStep(n);
  }

  async function sendCode(): Promise<boolean> {
    setBusy(true);
    const { error } = await authClient.emailOtp.sendVerificationOtp(
      { email: email.trim(), type: "sign-in" },
      { headers: captchaHeaders() },
    );
    resetCaptcha();
    setBusy(false);
    if (error) {
      setError(error.message ?? "Couldn't send the code.");
      return false;
    }
    // sendCode only ever runs inside a click handler, never during render —
    // event handlers are exempt from the purity rule (react.dev/reference/
    // react/useRef... "components-and-hooks-must-be-idempotent" is about render).
    // eslint-disable-next-line react-hooks/purity
    setSentAt(Date.now());
    setCode("");
    return true;
  }

  async function verifyCode(): Promise<boolean> {
    setBusy(true);
    const { error } = await authClient.signIn.emailOtp({ email: email.trim(), otp: code }, { headers: captchaHeaders() });
    resetCaptcha();
    setBusy(false);
    if (error) {
      setError(error.message ?? "That code didn't work.");
      return false;
    }
    return true;
  }

  async function signOut() {
    setBusy(true);
    await authClient.signOut();
    setBusy(false);
    setSignedIn(false);
    setEmail("");
  }

  // A switch, not a computed-key spread, because QuestionAnswers' fields are
  // distinct literal unions (Size | null, Genre[], ...) — an indexed
  // `{ [q.field]: value }` write can't be checked against that per-field.
  function pick(q: ChoiceQuestion, value: string) {
    setError("");
    setAnswers((prev) => {
      switch (q.field) {
        case "platforms": {
          const v = value as Platform;
          return { ...prev, platforms: prev.platforms.includes(v) ? prev.platforms.filter((x) => x !== v) : [...prev.platforms, v] };
        }
        case "genres": {
          const v = value as Genre;
          return { ...prev, genres: prev.genres.includes(v) ? prev.genres.filter((x) => x !== v) : [...prev.genres, v] };
        }
        case "size":
          return { ...prev, size: value as Size };
        case "method":
          return { ...prev, method: value as Method };
        case "volume":
          return { ...prev, volume: value as Volume };
        case "lang":
          return { ...prev, lang: value as Lang };
        case "os":
          return { ...prev, os: value as Os };
      }
    });
    clearTimeout(autoAdvance.current);
    // Picking "other" for language reveals a text field, so it doesn't auto-advance.
    const stay = q.field === "lang" && value === "other";
    if (!q.multi && !stay) autoAdvance.current = setTimeout(() => nextRef.current(), 420);
  }

  function isSelected(q: ChoiceQuestion, value: string): boolean {
    switch (q.field) {
      case "platforms":
        return answers.platforms.includes(value as Platform);
      case "genres":
        return answers.genres.includes(value as Genre);
      case "size":
        return answers.size === value;
      case "method":
        return answers.method === value;
      case "volume":
        return answers.volume === value;
      case "lang":
        return answers.lang === value;
      case "os":
        return answers.os === value;
    }
  }

  function fieldIsEmpty(q: ChoiceQuestion): boolean {
    switch (q.field) {
      case "platforms":
        return answers.platforms.length === 0;
      case "genres":
        return answers.genres.length === 0;
      case "size":
        return answers.size === null;
      case "method":
        return answers.method === null;
      case "volume":
        return answers.volume === null;
      case "lang":
        return answers.lang === null;
      case "os":
        return answers.os === null;
    }
  }

  async function submit() {
    setBusy(true);
    setSubmitError(null);
    const body: Answers = {
      name: name.trim(),
      platforms: answers.platforms,
      ...(answers.link.trim() ? { link: answers.link.trim() } : {}),
      size: answers.size as Size,
      method: answers.method as Method,
      genres: answers.genres,
      volume: answers.volume as Volume,
      lang: answers.lang as Lang,
      ...(answers.lang === "other" && answers.langOther.trim() ? { langOther: answers.langOther.trim() } : {}),
      os: answers.os as Os,
      ...(answers.notes.trim() ? { notes: answers.notes.trim() } : {}),
    };
    let res: Response;
    try {
      res = await submitApplication(body);
    } catch {
      setBusy(false);
      setSubmitError("Couldn't reach the server. Check your connection and try again.");
      return;
    }
    setBusy(false);
    if (res.status === 401) {
      setSignedIn(false);
      setStep(2);
      setError("Your session expired — sign in again to send this.");
      return;
    }
    if (!res.ok) {
      setSubmitError("Something went wrong sending that. Try again.");
      return;
    }
    const data = (await res.json()) as { status: Status };
    setStatus(data.status);
    go(12);
  }

  function next() {
    clearTimeout(autoAdvance.current);
    if (step === 1) {
      if (!name.trim()) return setError("Go on, any name works.");
      return go(2);
    }
    if (step === 2) {
      if (signedIn) return go(4);
      if (!emailValid(email)) return setError("That email looks off. Check for a typo?");
      if (!captchaToken || busy) return;
      setError("");
      void sendCode().then((ok) => ok && go(3));
      return;
    }
    if (step === 3) {
      if (!/^\d{6}$/.test(code)) return setError("The code is 6 digits.");
      if (!captchaToken || busy) return;
      setError("");
      void verifyCode().then((ok) => ok && go(4));
      return;
    }
    const q = CHOICE_QUESTIONS.find((c) => c.step === step);
    if (q) {
      if (!q.multi && fieldIsEmpty(q)) return setError("Pick one to keep going.");
      if (q.multi && !q.optional && fieldIsEmpty(q)) return setError("Pick at least one.");
    }
    if (step === 11) {
      if (busy) return;
      void submit();
      return;
    }
    go(step + 1);
  }
  // Refs must not be written during render; the timeout in pick() needs the
  // latest `next` closure, so it's kept current after every render instead.
  useEffect(() => {
    nextRef.current = next;
  });

  function back() {
    go(Math.max(0, step === 4 ? 2 : step - 1));
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement;
    const tag = target.tagName;
    const typing = tag === "INPUT" || tag === "TEXTAREA";
    if (e.key === "Enter") {
      if (tag === "TEXTAREA" && !(e.ctrlKey || e.metaKey)) return;
      // An option button is real (so Tab/focus-visible works), but its own
      // Enter-activates-button default would just re-toggle it instead of
      // continuing — so it's the one BUTTON case that doesn't defer to the
      // native click. The OK/Back/welcome/done buttons and links (<a>) keep
      // deferring: their onClick already does what Enter should do here.
      if ((tag === "BUTTON" && target.dataset.opt !== "true") || tag === "A") return;
      e.preventDefault();
      if (step < 12) next();
      return;
    }
    const q = CHOICE_QUESTIONS.find((c) => c.step === step);
    if (!typing && q && e.key.length === 1) {
      const idx = e.key.toUpperCase().charCodeAt(0) - 65;
      if (idx >= 0 && idx < q.options.length) {
        e.preventDefault();
        pick(q, q.options[idx].value);
      }
    }
  }

  const qNum = QNUM[step] ?? 0;
  const isWelcome = step === 0;
  const isQuestion = step >= 1 && step <= 11;
  const isDone = step === 12;
  const q = CHOICE_QUESTIONS.find((c) => c.step === step);
  const progressLabel = isDone ? "All 10 questions answered" : `Question ${qNum} of 10`;
  const showTurnstile = (step === 2 && !signedIn) || step === 3;

  let okLabel = "OK";
  if (step === 2) okLabel = signedIn ? "Continue" : "Send me a code";
  else if (step === 3) okLabel = "Verify";
  else if (step === 11) okLabel = answers.notes.trim() ? "Send application" : "Skip and send";
  else if (q?.multi && q.optional && fieldIsEmpty(q)) okLabel = "Skip";

  const hintA = step === 11 ? "or" : q ? "type a letter, then" : "or press";
  const hintKey = step === 11 ? "Ctrl + Enter" : "Enter ↵";
  const okDisabled = busy || (step === 2 && !signedIn && !captchaToken) || (step === 3 && !captchaToken);

  return (
    <div
      className="flex min-h-screen w-full flex-col bg-table font-sans text-base leading-normal text-ink outline-none"
      ref={rootRef}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <header className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 min-[900px]:h-[68px] min-[900px]:flex-nowrap min-[900px]:px-8 min-[900px]:py-0">
        <Link href="/" className="flex items-center gap-2.5" aria-label="Narrator home">
          <span
            aria-hidden="true"
            className="grid size-8 -rotate-[4deg] place-items-center rounded-[7px] bg-brand font-display text-lg text-white"
          >
            N
          </span>
          <span className="text-lg font-extrabold">Narrator</span>
          <span className="rounded-full border-[1.5px] border-ink px-2 py-0.5 font-mono text-[11px]">beta</span>
        </Link>
        <Link
          className={cn(
            "ml-auto rounded-full border-[1.5px] border-transparent px-3 py-2 text-sm font-semibold text-muted-foreground transition-colors hover:border-ink hover:text-ink min-[900px]:order-3 min-[900px]:ml-0",
            FOCUS,
          )}
          href="/"
        >
          Leave
        </Link>
        <ol
          className="order-last flex w-full items-center gap-1.5 min-[900px]:order-none min-[900px]:ml-auto min-[900px]:w-auto"
          aria-label={progressLabel}
        >
          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
            <li
              key={n}
              aria-current={n === qNum && !isDone ? "step" : undefined}
              className={cn(
                "grid h-[26px] flex-1 place-items-center rounded-lg border-[1.5px] font-mono text-[10.5px] transition-colors duration-200 min-[900px]:w-[34px] min-[900px]:flex-none",
                isDone || n < qNum
                  ? "border-ink bg-ink text-white"
                  : n === qNum
                    ? "border-brand bg-brand/10 font-bold text-brand ring-2 ring-brand"
                    : "border-input bg-background text-faint",
              )}
            >
              {n}
            </li>
          ))}
        </ol>
      </header>

      <main className="mx-2 mb-2 flex flex-1 items-center justify-center overflow-hidden rounded-[22px] bg-background shadow-[0_1px_0_rgba(20,20,20,0.04),0_28px_56px_-32px_rgba(20,20,20,0.45)] min-[900px]:mx-3 min-[900px]:mb-3 min-[900px]:rounded-[28px]">
        <section className="flex w-full max-w-[680px] flex-col px-4 py-10 min-[900px]:py-16">
          {isWelcome && (
            <div className={STEP}>
              <div className={QNUM_CLS}>Closed beta · about a minute</div>
              <h1 className={HERO}>
                Get in before <span className={HERO_MARK}>everyone else.</span>
              </h1>
              <p className={cn(HELP, "mt-5 text-[19px]")}>
                Narrator is in closed beta. Answer ten quick questions and we&rsquo;ll send you an invite with the next batch of testers.
              </p>
              <ul className="mt-5 flex flex-wrap gap-2.5">
                {["10 questions", "Email check", "No card, no catch"].map((f) => (
                  <li key={f} className="rounded-full border-[1.5px] border-ink px-3 py-[5px] text-[13.5px] font-semibold">
                    {f}
                  </li>
                ))}
              </ul>
              <div className={ROW}>
                <button className={SEAL_BTN} data-autofocus onClick={next}>
                  Let&rsquo;s go
                </button>
                <span className={HINT}>
                  or press <kbd className={KBD}>Enter ↵</kbd>
                </span>
              </div>
            </div>
          )}

          {isQuestion && (
            <div className={STEP} key={step}>
              <div className={QNUM_CLS}>
                <span>{qNum} → 10</span>
                {(step === 4 || step === 11) && <span className="text-muted-foreground"> · optional</span>}
              </div>

              <h2 className={TITLE} id="qtitle">
                {step === 1 && "First up, what should we call you?"}
                {step === 2 && "Where should the invite land?"}
                {step === 3 && "Check your inbox."}
                {q && q.title}
                {step === 11 && "Anything else we should know?"}
              </h2>
              <p className={HELP}>
                {step === 1 && "Your name, or your channel’s. Whatever you answer to."}
                {step === 2 && "We’ll send a 6-digit code to check it’s really you. No newsletters, promise."}
                {step === 3 && `We sent a 6-digit code to ${email.trim()}. It expires in 5 minutes.`}
                {q && q.help}
                {step === 11 && "Like the one thing recap tools always get wrong. Or skip it, that’s fine too."}
              </p>

              <div className="mt-[30px] flex max-w-[560px] flex-col gap-2.5">
                {step === 1 && (
                  <input
                    className={UNDERLINE}
                    id="f-name"
                    type="text"
                    autoComplete="name"
                    maxLength={80}
                    aria-labelledby="qtitle"
                    placeholder="Your name or your channel's"
                    value={name}
                    data-autofocus
                    onChange={(e) => {
                      setName(e.target.value);
                      setError("");
                    }}
                  />
                )}

                {step === 2 && !signedIn && (
                  <>
                    <input
                      className={UNDERLINE}
                      id="f-email"
                      type="email"
                      autoComplete="email"
                      inputMode="email"
                      aria-labelledby="qtitle"
                      placeholder="you@example.com"
                      value={email}
                      data-autofocus
                      onChange={(e) => {
                        setEmail(e.target.value);
                        setError("");
                      }}
                    />
                    <div className="flex items-center gap-2 font-mono text-[11.5px] text-muted-foreground">
                      <i className="inline-block size-3.5 rounded-full border-2 border-video" />
                      Protected by Cloudflare Turnstile
                    </div>
                  </>
                )}
                {step === 2 && signedIn && (
                  <>
                    <div className="break-all text-2xl font-bold">{email}</div>
                    <div className="text-[14.5px] font-bold text-video">✓ Signed in and verified</div>
                    <div className="flex flex-wrap gap-[18px] text-sm">
                      <button className={LINK_BTN} onClick={signOut} disabled={busy}>
                        Not you? Sign out
                      </button>
                    </div>
                  </>
                )}

                {step === 3 && (
                  <>
                    <div className="group relative">
                      <div className="relative grid grid-cols-6 gap-1.5 min-[900px]:grid-cols-[repeat(6,56px)] min-[900px]:gap-2.5">
                        {Array.from({ length: 6 }, (_, i) => (
                          <div
                            key={i}
                            className={cn(
                              "grid h-14 place-items-center rounded-xl border-[1.5px] border-input font-mono text-[22px] min-[900px]:h-[66px] min-[900px]:text-[28px]",
                              code[i] ? "bg-cap" : "bg-background",
                              !code[i] &&
                                i === code.length &&
                                "group-focus-within:border-brand group-focus-within:ring-2 group-focus-within:ring-brand",
                            )}
                            aria-hidden="true"
                          >
                            {code[i] ?? ""}
                          </div>
                        ))}
                        <input
                          id="f-code"
                          type="text"
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          maxLength={6}
                          aria-label="6-digit code"
                          className="absolute inset-0 size-full cursor-text text-base opacity-0"
                          value={code}
                          data-autofocus
                          onChange={(e) => {
                            setCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                            setError("");
                          }}
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-[18px] text-sm">
                      <button className={LINK_BTN} disabled={secsLeft > 0 || !captchaToken || busy} onClick={() => void sendCode()}>
                        {secsLeft > 0 ? `Send again in ${secsLeft}s` : "Didn't get it? Send again"}
                      </button>
                      <button className={LINK_BTN} onClick={() => go(2)}>
                        Wrong email? Change it
                      </button>
                    </div>
                  </>
                )}

                {q && (
                  <>
                    <div
                      className={cn("grid gap-2.5", q.options.length > 5 && "min-[900px]:grid-cols-2")}
                      role="group"
                      aria-labelledby="qtitle"
                    >
                      {q.options.map((o, i) => (
                        <button
                          key={o.value}
                          className={cn(
                            "group/opt flex min-h-[52px] items-center gap-3.5 rounded-[14px] border-[1.5px] border-input bg-background py-2.5 pl-2.5 pr-4 text-left text-[16.5px] font-semibold transition hover:-translate-y-px hover:border-ink hover:shadow-[0_10px_20px_-14px_rgba(20,20,20,0.5)] aria-pressed:border-ink aria-pressed:bg-ink aria-pressed:text-white",
                            FOCUS,
                          )}
                          aria-pressed={isSelected(q, o.value)}
                          data-opt="true"
                          data-autofocus={i === 0 ? true : undefined}
                          onClick={() => pick(q, o.value)}
                        >
                          <span className="grid size-7 flex-none place-items-center rounded-lg border-[1.5px] border-input bg-background font-mono text-xs font-medium text-ink group-aria-pressed/opt:border-brand group-aria-pressed/opt:bg-brand group-aria-pressed/opt:text-white">
                            {String.fromCharCode(65 + i)}
                          </span>
                          {o.label}
                          <span className="ml-auto font-mono text-[13px] opacity-0 group-aria-pressed/opt:opacity-100" aria-hidden="true">
                            ✓
                          </span>
                        </button>
                      ))}
                    </div>
                    {step === 4 && (
                      <>
                        <label htmlFor="f-link" className="mt-2.5 text-sm font-bold">
                          Channel or profile link <span className="font-medium text-muted-foreground">(optional)</span>
                        </label>
                        <input
                          className={PILL_INPUT}
                          id="f-link"
                          type="text"
                          inputMode="url"
                          autoCapitalize="none"
                          maxLength={200}
                          placeholder="youtube.com/@yourchannel"
                          value={answers.link}
                          onChange={(e) => setAnswers((prev) => ({ ...prev, link: e.target.value }))}
                        />
                      </>
                    )}
                    {step === 9 && answers.lang === "other" && (
                      <>
                        <label htmlFor="f-lang" className="mt-2.5 text-sm font-bold">
                          Which one?
                        </label>
                        <input
                          className={PILL_INPUT}
                          id="f-lang"
                          type="text"
                          maxLength={40}
                          placeholder="Tamil, Spanish, Bahasa…"
                          value={answers.langOther}
                          onChange={(e) => setAnswers((prev) => ({ ...prev, langOther: e.target.value }))}
                        />
                      </>
                    )}
                  </>
                )}

                {step === 11 && (
                  <textarea
                    className="min-h-[130px] w-full resize-y rounded-[14px] border-[1.5px] border-input bg-transparent px-4 py-3.5 text-lg font-medium text-ink outline-none placeholder:font-medium focus:border-brand"
                    id="f-notes"
                    maxLength={2000}
                    aria-labelledby="qtitle"
                    placeholder="Honestly, the voices always sound bored…"
                    value={answers.notes}
                    data-autofocus
                    onChange={(e) => setAnswers((prev) => ({ ...prev, notes: e.target.value }))}
                  />
                )}

                {error && (
                  <div className="text-[14.5px] font-semibold text-destructive" role="alert">
                    {error}
                  </div>
                )}
                {step === 4 && <div className="text-[14.5px] font-bold text-video">✓ Email verified</div>}
              </div>

              <div className={ROW}>
                <button ref={okButtonRef} className={SEAL_BTN} onClick={next} disabled={okDisabled}>
                  {okLabel}
                </button>
                <span className={HINT}>
                  {hintA} <kbd className={KBD}>{hintKey}</kbd>
                </span>
                <button
                  className={cn("ml-auto px-1 py-3 text-sm font-semibold text-muted-foreground hover:text-ink", FOCUS)}
                  onClick={back}
                >
                  ← Back
                </button>
              </div>
            </div>
          )}

          {isDone && (
            <div className={STEP}>
              <div className={QNUM_CLS}>Application sent</div>
              <h1 className={HERO}>
                You&rsquo;re on <span className={HERO_MARK}>the list.</span>
              </h1>
              <p className={cn(HELP, "mt-5 text-[19px]")}>
                We let testers in a small batch at a time. When it&rsquo;s your turn, an invite with a download link lands at{" "}
                <b className="break-all text-ink">{email}</b>.{status === "invited" && " You're already invited — check your inbox."}
              </p>
              <div className={cn(CAPBOX, "mt-6 max-w-[600px]")}>{summary(name, answers)}</div>
              <div className={ROW}>
                <Link className={SEAL_BTN} href="/" data-autofocus>
                  Back to the homepage
                </Link>
                <button className={GHOST_BTN} onClick={() => go(4)}>
                  Edit my answers
                </button>
              </div>
            </div>
          )}

          {submitError && step === 11 && (
            <div className={ROW}>
              <div className="text-[14.5px] font-semibold text-destructive" role="alert">
                {submitError}
              </div>
              <button className={GHOST_BTN} onClick={() => void submit()} disabled={busy}>
                Retry
              </button>
            </div>
          )}

          {showTurnstile && (
            <div className="mt-6 max-w-[560px]">
              <Turnstile
                ref={turnstileRef}
                siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY!}
                onSuccess={setCaptchaToken}
                onExpire={() => setCaptchaToken(null)}
                options={{ size: "flexible" }}
              />
            </div>
          )}
        </section>
      </main>
    </div>
  );
}

const FOCUS = "outline-none focus-visible:outline-[2.5px] focus-visible:outline-offset-[3px] focus-visible:outline-brand";
const STEP = "motion-safe:animate-qstep";
const QNUM_CLS = "mb-3.5 flex items-center gap-2 font-mono text-[13px] text-brand";
const TITLE = "text-[clamp(28px,3.1vw,42px)] font-extrabold leading-[1.12] tracking-[-0.015em] text-balance";
const HELP = "mt-3 max-w-[560px] text-[17px] text-muted-foreground";
const HERO = "font-display text-[clamp(44px,5.6vw,84px)] font-normal leading-[0.95] text-balance";
const HERO_MARK = "inline-block -rotate-[1.5deg] bg-ink px-[0.14em] pb-[0.04em] text-white";
const ROW = "mt-8 flex flex-wrap items-center gap-3.5";
const HINT = "font-mono text-xs text-muted-foreground";
const KBD = "rounded border-[1.5px] border-b-[3px] border-input px-1.5 py-px font-mono text-ink";
const UNDERLINE =
  "w-full rounded-none border-0 border-b-2 border-input bg-transparent px-0.5 py-2.5 text-xl font-semibold text-ink outline-none placeholder:font-medium focus:border-brand min-[900px]:text-2xl";
const PILL_INPUT =
  "h-12 w-full rounded-full border-[1.5px] border-input bg-background px-[18px] text-[15px] text-ink outline-none focus:border-brand";
const LINK_BTN = cn(
  "font-semibold underline decoration-[1.5px] underline-offset-4 disabled:cursor-default disabled:opacity-55 disabled:decoration-transparent",
  FOCUS,
);
const BTN = cn(
  "inline-flex min-h-[50px] items-center gap-2.5 rounded-full border-[1.5px] border-ink px-6 text-base font-extrabold transition disabled:cursor-default disabled:opacity-50",
  FOCUS,
);
const SEAL_BTN = cn(
  BTN,
  "bg-brand text-white shadow-[3px_3px_0_var(--home-ink)] enabled:hover:-translate-x-px enabled:hover:-translate-y-px enabled:hover:shadow-[4px_4px_0_var(--home-ink)]",
);
const GHOST_BTN = cn(BTN, "bg-background enabled:hover:bg-muted");
const CAPBOX =
  "relative rounded-[2px] border-2 border-ink bg-cap px-3.5 py-3 font-serif text-[16.5px] leading-snug shadow-[3px_3px_0_var(--home-ink)] min-[900px]:px-5 min-[900px]:py-[18px] min-[900px]:text-[22px] min-[900px]:leading-[1.4] min-[900px]:shadow-[5px_5px_0_var(--home-ink)]";
