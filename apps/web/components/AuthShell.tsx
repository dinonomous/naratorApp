import Link from "next/link";

// The frame for every signed-in/out utility page (sign-in, consent, account, desktop
// hand-off): the homepage's warm table and white sheet, its seal mark and display
// headline, and optionally a narrator caption. Pages pass only their content.
export function AuthShell({
  title,
  accent,
  caption,
  wide,
  children,
}: {
  title: string;
  accent?: string;
  caption?: string;
  wide?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-table text-[#141414]">
      <header className="mx-auto flex h-[68px] w-full max-w-[1200px] items-center justify-between px-6">
        <Link href="/" className="flex items-center gap-2.5 text-lg font-extrabold tracking-tight" aria-label="Narrator home">
          <span
            aria-hidden="true"
            className="grid size-8 -rotate-[4deg] place-items-center rounded-[7px] bg-brand font-[family-name:var(--typeface-display)] text-lg text-white"
          >
            N
          </span>
          Narrator
        </Link>
        <Link href="/" className="text-sm font-semibold text-muted-foreground hover:text-foreground">
          Back to home
        </Link>
      </header>

      <main className="flex flex-1 items-center justify-center px-3 pb-12 pt-4">
        <div
          className={`w-full rounded-[28px] bg-background px-6 py-10 shadow-[0_1px_0_rgba(20,20,20,0.04),0_28px_56px_-32px_rgba(20,20,20,0.45)] sm:px-10 ${
            wide ? "max-w-xl" : "max-w-[440px]"
          }`}
        >
          <h1 className="font-[family-name:var(--typeface-display)] text-[clamp(30px,6vw,40px)] font-normal leading-[1] tracking-tight">
            {title}
            {accent && (
              <>
                <br />
                <span className="text-brand">{accent}</span>
              </>
            )}
          </h1>
          <div className="mt-7">{children}</div>
          {caption && (
            <div className="mt-8">
              <span className="ml-2.5 inline-block bg-[#141414] px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.1em] text-white">
                Narrated by the Riot
              </span>
              <p className="-mt-px border-2 border-[#141414] bg-[var(--home-cap)] px-4 py-3.5 font-serif text-[17px] leading-snug shadow-[4px_4px_0_#141414]">
                {caption}
              </p>
            </div>
          )}
        </div>
      </main>

      <footer className="pb-8 text-center text-xs text-faint">
        <Link href="/privacy" className="hover:text-foreground">
          Privacy
        </Link>
        <span className="mx-2">·</span>
        Closed beta
      </footer>
    </div>
  );
}
