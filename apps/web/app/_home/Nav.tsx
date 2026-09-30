import Link from "next/link";
import styles from "./home.module.css";

export function Nav() {
  return (
    <header className={styles.nav}>
      <div className={`${styles.wrap} ${styles.navRow}`}>
        <Link href="/" className={styles.brand} aria-label="Narrator home">
          <span className={styles.seal} aria-hidden="true">
            N
          </span>
          Narrator
        </Link>
        <nav className={styles.navLinks} aria-label="Sections">
          <a href="#how">How it works</a>
          <a href="#narrators">Narrators</a>
          <a href="#compare">Compare</a>
          <a href="#pricing">Pricing</a>
          <a href="#faq">FAQ</a>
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
