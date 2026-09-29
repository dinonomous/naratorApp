export default function Privacy() {
  return (
    <main className="mx-auto max-w-2xl px-4 py-16">
      <h1 className="font-serif text-3xl font-medium text-foreground">Privacy</h1>

      <h2 className="mt-8 text-lg font-medium text-foreground">What we collect by default</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
        <li>App start: version, OS, architecture, GPU provider.</li>
        <li>Stage completed or failed: which stage, how long it took, counts, and the error class (never the error message).</li>
        <li>LLM call metadata: provider, model, tokens, cost, latency, and whether it succeeded.</li>
        <li>Account email, device name, platform and app version.</li>
        <li>IP address and country, for security (fraud and abuse detection).</li>
      </ul>

      <h2 className="mt-8 text-lg font-medium text-foreground">What we never collect</h2>
      <p className="mt-2 text-muted-foreground">
        Prompts, narration text, images, file paths, and series titles never leave your computer.
      </p>

      <h2 className="mt-8 text-lg font-medium text-foreground">Opting out</h2>
      <p className="mt-2 text-muted-foreground">
        Turn off the analytics switch in the desktop app&apos;s Settings page at any time.
      </p>

      <h2 className="mt-8 text-lg font-medium text-foreground">Beta applications</h2>
      <p className="mt-2 text-muted-foreground">
        If you apply for the closed beta, we store your answers and your verified email to pick testers. Deleting
        your account deletes your application with it.
      </p>

      <h2 className="mt-8 text-lg font-medium text-foreground">Deleting your account</h2>
      <p className="mt-2 text-muted-foreground">
        Delete your account, and everything tied to it, from the{" "}
        <a href="/account" className="text-brand underline underline-offset-2">
          account page
        </a>
        .
      </p>
    </main>
  );
}
