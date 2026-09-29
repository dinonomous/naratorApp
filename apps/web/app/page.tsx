import Link from "next/link";

export default function Home() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 px-4 text-center">
      <h1 className="font-serif text-4xl font-medium text-foreground">Narator</h1>
      <p className="text-muted-foreground">Turn comic chapters into narrated video.</p>
      <Link
        href="/sign-in"
        className="rounded-full bg-primary px-5 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90"
      >
        Sign in
      </Link>
    </main>
  );
}
