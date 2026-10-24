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
          <a href="#how">How it works</a>
          <a href="#pricing">Pricing</a>
          <Link href="/account">Account</Link>
          <Link href="/privacy">Privacy</Link>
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
