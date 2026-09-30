import Link from "next/link";
import styles from "./home.module.css";

export function Final() {
  return (
    <section className={`${styles.sheet} ${styles.final}`} id="join">
      <div className={`${styles.wrap} ${styles.finalGrid}`}>
        <div>
          <h2>Tonight’s chapter is already out.</h2>
          <p>Get into the beta and have its recap up before the other channels finish reading it. The form takes a minute.</p>
          <div className={styles.ctas}>
            <Link className={`${styles.btn} ${styles.btnInk}`} href="/beta">
              Join the closed beta
            </Link>
            <a className={styles.btn} href="#faq">
              Read the FAQ
            </a>
          </div>
        </div>
        <div className={styles.fan} aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element -- decorative stack */}
          <img src="/home/recap-2.webp" alt="" loading="lazy" />
          {/* eslint-disable-next-line @next/next/no-img-element -- decorative stack */}
          <img src="/home/recap-1.webp" alt="" loading="lazy" />
          {/* eslint-disable-next-line @next/next/no-img-element -- decorative stack */}
          <img src="/home/recap-0.webp" alt="" loading="lazy" />
        </div>
      </div>
    </section>
  );
}
