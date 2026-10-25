import Link from "next/link";
import styles from "./home.module.css";

export function Nav() {
  return (
    <header className={styles.nav}>
      <div className={`${styles.wrap} ${styles.navRow}`}>
        <Link href="/" className={styles.brand}>
          <span className={styles.seal} aria-hidden="true">
            N
          </span>
          Narrator
        </Link>
        <nav className={styles.navLinks} aria-label="Sections">
          <Link href="/#how">How it works</Link>
          <Link href="/#narrators">Narrators</Link>
          <Link href="/#compare">Compare</Link>
          <Link href="/#pricing">Pricing</Link>
          <Link href="/#faq">FAQ</Link>
        </nav>
        <div className={styles.navRight}>
          <Link className={styles.signin} href="/sign-in">
            Sign in
          </Link>
          <Link className={`${styles.btn} ${styles.btnInk}`} href="/beta">
            Join the beta
          </Link>
        </div>
      </div>
    </header>
  );
}
