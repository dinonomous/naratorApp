"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Turnstile, type TurnstileInstance } from "@marsidev/react-turnstile";
import { authClient } from "@/lib/auth-client";
import { cn } from "@/lib/utils";
import styles from "./beta.module.css";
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

const API_URL = process.env.NEXT_PUBLIC_API_URL;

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

// Live narration from The Riot (the comedy narrator), reacting to each
// answer (docs/HOMEPAGE.md §6.1). Ported from Beta.dc.html's caption(), with
// field-name lookups replacing index math and "Narator" fixed to "Narrator".
function caption(step: number, name: string, signedIn: boolean, a: QuestionAnswers): string {
  const who = name.trim() || "The applicant";
  switch (step) {
    case 0:
      return "Ten questions. One minute. Easily the most important sixty seconds of this person's week.";
    case 1:
      return name.trim()
        ? `They go by ${name.trim()}. The form will remember that. Forms always do.`
        : "The applicant approaches the form. Their name remains, for now, classified.";
    case 2:
      return signedIn
        ? `${who} is already signed in. No code needed this time.`
        : `${who} hands over an email address, fully aware of what inboxes have done to people.`;
    case 3:
      return "Six digits are dispatched. Somewhere, an inbox trembles.";
    case 4:
      if (!a.platforms.length) {
        return `The code checks out. ${who} is, officially, a real human being. Now: where will the recaps be unleashed?`;
      }
      return `${a.platforms.map(platformLabel).join(", ")}. The algorithm has no idea what's coming.`;
    case 5:
      return a.size
        ? ({
            idea: "Just an idea. Every empire starts as one. Most of them start in a group chat.",
            lt1k: "Under a thousand. A small crowd, but they showed up.",
            "1k_10k": "Thousands of subscribers. That's a stadium, if the stadium were quite small.",
            "10k_100k": "Tens of thousands. People recognise the voice now.",
            "100k_plus": `Six figures. We will be addressing ${who} as "boss" from here on.`,
          } satisfies Record<Size, string>)[a.size]
        : "A delicate question. The form lowers its voice.";
    case 6:
      return a.method
        ? ({
            by_hand: "By hand. Every cut, every line, every voice. A true craftsperson. Also, visibly tired.",
            editor: "They pay an editor. The editor is presumably also tired.",
            ai_tool: "Another tool. We won't name names. We already did, on the homepage.",
            not_started: "A clean slate. No bad habits to unlearn.",
          } satisfies Record<Method, string>)[a.method]
        : "The room goes quiet. Everyone wants to know how the sausage is made.";
    case 7: {
      if (!a.genres.length) return "Pick your poison. Genres, that is.";
      const last = a.genres[a.genres.length - 1];
      return (
        {
          action: "Action. The Ghost narrator just sat up a little straighter.",
          power_fantasy: "Power fantasy. The Herald clears his throat.",
          murim: "Murim. Somewhere, an old master nods slowly.",
          romance: "Romance. The Witness is already taking notes.",
          drama: "Drama. The Witness cancels its plans for the evening.",
          horror: "Horror. Descent has been waiting for this.",
          comedy: "Comedy. I'd like to think that's why I'm here.",
          isekai: "Isekai. A truck driver somewhere feels a chill.",
          other: "Something else. A person of mystery.",
        } satisfies Record<Genre, string>
      )[last];
    }
    case 8:
      return a.volume
        ? ({
            "1_5": "Steady. Sustainable. Their doctor would approve.",
            "5_20": "Up to twenty a week. A respectable pace for a respectable person.",
            "20_50": "Fifty chapters a week. The keyboard fears them.",
            "50_plus": "No cap. We said it on the homepage and we meant it.",
          } satisfies Record<Volume, string>)[a.volume]
        : `The question of volume. The servers brace themselves. Then remember they're on ${who}'s computer.`;
    case 9:
      return a.lang
        ? ({
            en: "English. A classic.",
            hi: "हिंदी. Narrator writes it and voices it, too.",
            both: "Both. Twice the reach, twice the recaps.",
            other: "Another language. Noted, underlined, circled twice.",
          } satisfies Record<Lang, string>)[a.lang]
        : "Which language? The narrator stretches its vocal cords.";
    case 10:
      return a.os
        ? ({
            windows: "Windows. The people's choice.",
            macos: "A Mac. Tasteful.",
            linux: "Linux. They compiled their own opinions.",
            unsure: "Undecided. A computer will be chosen when the time is right.",
          } satisfies Record<Os, string>)[a.os]
        : "The final technical question. The tension is unbearable. It is about operating systems.";
    case 11:
      return "Last question. The floor is theirs. Nobody is timing this.";
    default:
      return `And so ${who} joined the beta. The rest, as they say, is chapter two.`;
  }
}

function summary(name: string, a: QuestionAnswers): string {
  const who = name.trim() || "You";
  const where = a.platforms.length ? a.platforms.map(platformLabel).join(" and ") : "wherever the mood takes them";
  const parts = [`${who} makes recaps for ${where}.`];
  if (a.genres.length) parts.push(`Mostly ${a.genres.map((g) => genreLabel(g).toLowerCase()).join(", ")}.`);
  if (a.volume) {
    const volumeText = { "1_5": "One to five", "5_20": "Five to twenty", "20_50": "Twenty to fifty", "50_plus": "Fifty or more" }[
      a.volume
    ];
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
    fetch(`${API_URL}/v1/me`, { credentials: "include" })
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
      res = await fetch(`${API_URL}/v1/beta/applications`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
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
    <div className={styles.page} ref={rootRef} tabIndex={-1} onKeyDown={onKeyDown}>
      <header className={styles.top}>
        <Link href="/" style={{ display: "flex", alignItems: "center", gap: 10 }} aria-label="Narrator home">
          <span className={styles.sealMark}>N</span>
          <span style={{ fontWeight: 800, fontSize: 18 }}>Narrator</span>
          <span style={{ fontFamily: "var(--typeface-mono)", fontSize: 11, border: "1.5px solid var(--home-ink)", borderRadius: 999, padding: "2px 8px" }}>
            beta
          </span>
        </Link>
        <div className={styles.strip} aria-label={progressLabel}>
          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => (
            <i key={n} className={isDone || n < qNum ? styles.done : n === qNum ? styles.cur : undefined}>
              {n}
            </i>
          ))}
        </div>
        <Link className={styles.leave} href="/">
          Leave
        </Link>
      </header>

      <main className={styles.stage}>
        <section className={styles.formside}>
          {isWelcome && (
            <div className={styles.qStep}>
              <div className={styles.qnum}>Closed beta · about a minute</div>
              <h1 className={styles.heroT}>
                Get in before <span>everyone else.</span>
              </h1>
              <p className={styles.qhelp} style={{ fontSize: 19, marginTop: 22 }}>
                Narrator is in closed beta. Answer ten quick questions and we&rsquo;ll send you an invite with the next
                batch of testers.
              </p>
              <div className={styles.facts}>
                <span>10 questions</span>
                <span>Email check</span>
                <span>No card, no catch</span>
              </div>
              <div className={styles.row}>
                <button className={cn(styles.btn, styles.btnSeal)} data-autofocus onClick={next}>
                  Let&rsquo;s go
                </button>
                <span className={styles.hint}>
                  or press <kbd>Enter ↵</kbd>
                </span>
              </div>
            </div>
          )}

          {isQuestion && (
            <div className={styles.qStep} key={step}>
              <div className={styles.qnum}>
                <span>{qNum} → 10</span>
                {(step === 4 || step === 11) && <span style={{ color: "var(--muted-foreground)" }}> · optional</span>}
              </div>

              {step === 1 && (
                <>
                  <h2 className={styles.qtitle} id="qtitle">
                    First up, what should we call you?
                  </h2>
                  <p className={styles.qhelp}>Your name, or your channel&rsquo;s. Whatever you answer to.</p>
                </>
              )}
              {step === 2 && (
                <>
                  <h2 className={styles.qtitle} id="qtitle">
                    Where should the invite land?
                  </h2>
                  <p className={styles.qhelp}>
                    We&rsquo;ll send a 6-digit code to check it&rsquo;s really you. No newsletters, promise.
                  </p>
                </>
              )}
              {step === 3 && (
                <>
                  <h2 className={styles.qtitle} id="qtitle">
                    Check your inbox.
                  </h2>
                  <p className={styles.qhelp}>We sent a 6-digit code to {email.trim()}. It expires in 5 minutes.</p>
                </>
              )}
              {q && (
                <>
                  <h2 className={styles.qtitle} id="qtitle">
                    {q.title}
                  </h2>
                  <p className={styles.qhelp}>{q.help}</p>
                </>
              )}
              {step === 11 && (
                <>
                  <h2 className={styles.qtitle} id="qtitle">
                    Anything else we should know?
                  </h2>
                  <p className={styles.qhelp}>
                    Like the one thing recap tools always get wrong. Or skip it, that&rsquo;s fine too.
                  </p>
                </>
              )}

              <div className={styles.answer}>
                {step === 1 && (
                  <input
                    className={styles.txt}
                    id="f-name"
                    type="text"
                    autoComplete="name"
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
                      className={styles.txt}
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
                    <div className={styles.turn}>
                      <i />
                      Protected by Cloudflare Turnstile
                    </div>
                  </>
                )}
                {step === 2 && signedIn && (
                  <>
                    <div style={{ fontSize: 24, fontWeight: 700 }}>{email}</div>
                    <div className={styles.ok}>✓ Signed in and verified</div>
                    <div className={styles.links}>
                      <button className={styles.linkbtn} onClick={signOut} disabled={busy}>
                        Not you? Sign out
                      </button>
                    </div>
                  </>
                )}

                {step === 3 && (
                  <>
                    <div className={styles.otpWrap}>
                      <div className={styles.otp}>
                        {Array.from({ length: 6 }, (_, i) => (
                          <div
                            key={i}
                            className={cn(styles.box, code[i] ? styles.fill : i === code.length ? styles.next : undefined)}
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
                          value={code}
                          data-autofocus
                          onChange={(e) => {
                            setCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                            setError("");
                          }}
                        />
                      </div>
                    </div>
                    <div className={styles.links}>
                      <button
                        className={styles.linkbtn}
                        disabled={secsLeft > 0 || !captchaToken || busy}
                        onClick={() => void sendCode()}
                      >
                        {secsLeft > 0 ? `Send again in ${secsLeft}s` : "Didn't get it? Send again"}
                      </button>
                      <button className={styles.linkbtn} onClick={() => go(2)}>
                        Wrong email? Change it
                      </button>
                    </div>
                  </>
                )}

                {q && (
                  <>
                    <div
                      className={q.options.length > 5 ? styles.grid2 : styles.answerList}
                      role="group"
                      aria-labelledby="qtitle"
                    >
                      {q.options.map((o, i) => {
                        const selected = isSelected(q, o.value);
                        return (
                          <button
                            key={o.value}
                            className={cn(styles.opt, selected && styles.sel)}
                            aria-pressed={selected}
                            data-opt="true"
                            data-autofocus={i === 0 ? true : undefined}
                            onClick={() => pick(q, o.value)}
                          >
                            <span className={styles.k}>{String.fromCharCode(65 + i)}</span>
                            {o.label}
                            <span className={styles.tick}>✓</span>
                          </button>
                        );
                      })}
                    </div>
                    {step === 4 && (
                      <>
                        <label htmlFor="f-link" style={{ fontWeight: 700, fontSize: 14, marginTop: 10 }}>
                          Channel or profile link <span style={{ color: "var(--muted-foreground)", fontWeight: 500 }}>(optional)</span>
                        </label>
                        <input
                          className={styles.smallTxt}
                          id="f-link"
                          type="url"
                          placeholder="youtube.com/@yourchannel"
                          value={answers.link}
                          onChange={(e) => setAnswers((prev) => ({ ...prev, link: e.target.value }))}
                        />
                      </>
                    )}
                    {step === 9 && answers.lang === "other" && (
                      <>
                        <label htmlFor="f-lang" style={{ fontWeight: 700, fontSize: 14, marginTop: 10 }}>
                          Which one?
                        </label>
                        <input
                          className={styles.smallTxt}
                          id="f-lang"
                          type="text"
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
                    className={styles.txt}
                    id="f-notes"
                    aria-labelledby="qtitle"
                    placeholder="Honestly, the voices always sound bored…"
                    value={answers.notes}
                    data-autofocus
                    onChange={(e) => setAnswers((prev) => ({ ...prev, notes: e.target.value }))}
                  />
                )}

                {error && (
                  <div className={styles.err} role="alert">
                    {error}
                  </div>
                )}
                {step === 4 && <div className={styles.ok}>✓ Email verified</div>}
              </div>

              <div className={styles.row}>
                <button ref={okButtonRef} className={cn(styles.btn, styles.btnSeal)} onClick={next} disabled={okDisabled}>
                  {okLabel}
                </button>
                <span className={styles.hint}>
                  {hintA} <kbd>{hintKey}</kbd>
                </span>
                <button className={styles.back} onClick={back} style={{ marginLeft: "auto" }}>
                  ← Back
                </button>
              </div>
            </div>
          )}

          {isDone && (
            <div className={styles.qStep}>
              <div className={styles.qnum}>Application sent</div>
              <h1 className={styles.heroT}>
                You&rsquo;re on <span>the list.</span>
              </h1>
              <p className={styles.qhelp} style={{ fontSize: 19, marginTop: 22 }}>
                We let testers in a small batch at a time. When it&rsquo;s your turn, an invite with a download link
                lands at <b style={{ color: "var(--home-ink)" }}>{email}</b>.
                {status === "invited" && " You're already invited — check your inbox."}
              </p>
              <div className={cn(styles.capbox, styles.summary)}>{summary(name, answers)}</div>
              {submitError && (
                <div className={styles.err} role="alert">
                  {submitError}
                </div>
              )}
              <div className={styles.row}>
                <Link className={cn(styles.btn, styles.btnSeal)} href="/" data-autofocus>
                  Back to the homepage
                </Link>
                <button className={cn(styles.btn, styles.btnGhost)} onClick={() => go(4)}>
                  Edit my answers
                </button>
              </div>
            </div>
          )}

          {submitError && step === 11 && (
            <div className={styles.row}>
              <div className={styles.err} role="alert">
                {submitError}
              </div>
              <button className={cn(styles.btn, styles.btnGhost)} onClick={() => void submit()} disabled={busy}>
                Retry
              </button>
            </div>
          )}

          {showTurnstile && (
            <Turnstile
              ref={turnstileRef}
              siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY!}
              onSuccess={setCaptchaToken}
              onExpire={() => setCaptchaToken(null)}
              options={{ size: "flexible" }}
            />
          )}
        </section>

        <aside className={styles.narrside} aria-live="polite">
          <div className={styles.speed} aria-hidden="true" />
          <div className={styles.sil} aria-hidden="true" />
          <span className={styles.who}>Narrated live by The Riot</span>
          <div className={styles.capbox}>{caption(step, name, signedIn, answers)}</div>
        </aside>
      </main>
    </div>
  );
}
