import Link from "next/link";
import styles from "./home.module.css";

export function Footer() {
  return (
    <footer className={styles.footer}>
      <div className={`${styles.wrap} ${styles.footRow}`}>
        <Link href="/" className={styles.brand}>
          <span className={styles.seal} aria-hidden="true">
            N
          </span>
          Narrator
        </Link>
        <nav aria-label="Footer">
          <Link href="/beta">Join the beta</Link>
          <Link href="/#how">How it works</Link>
          <Link href="/#pricing">Pricing</Link>
          <Link href="/guides">Guides</Link>
          <Link href="/changelog">Changelog</Link>
          <Link href="/about">About</Link>
          <Link href="/account">Account</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
          <Link href="/sign-in">Sign in</Link>
        </nav>
        <small>© 2026 Narrator</small>
      </div>
      <p className={`${styles.wrap} ${styles.credit}`}>
        Sample comic:{" "}
        <a href="https://www.peppercarrot.com" rel="noopener">
          Pepper&amp;Carrot
        </a>{" "}
        by David Revoy,{" "}
        <a href="https://creativecommons.org/licenses/by/4.0/" rel="license noopener">
          CC BY 4.0
        </a>
        , relaid as a vertical strip and narrated by Narrator.
      </p>
    </footer>
  );
}
