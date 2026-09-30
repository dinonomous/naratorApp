import Link from "next/link";
import styles from "./home.module.css";
import { HeroStage } from "./HeroStage";
import { STATS } from "./data";

export function Hero() {
  return (
    <section className={`${styles.sheet} ${styles.hero}`} id="top">
      <div className={styles.wrap}>
        <div className={styles.heroGrid}>
          <div>
            <span className={styles.badge}>
              <i aria-hidden="true" />
              Closed beta · invites go out in small batches
            </span>
            <h1 className={styles.h1}>
              Chapter in.
              <br />
              <em>Recap video out.</em>
            </h1>
          </div>
          <div>
            <p className={styles.lede}>
              Narrator cuts a manhwa chapter into panels, learns who everyone is, writes the narration, voices it and
              renders a video ready for YouTube. On your own computer, in about fifteen minutes.
            </p>
            <div className={styles.ctas}>
              <Link className={`${styles.btn} ${styles.btnSeal}`} href="/beta">
                Join the closed beta
              </Link>
              <a className={styles.btn} href="#how">
                See how it works
              </a>
            </div>
            <p className={styles.fine}>Windows, macOS and Linux · Bring your own AI key · No chapter limit</p>
          </div>
        </div>
        <HeroStage />

        <div className={styles.stats}>
          {STATS.map((s) => (
            <div className={styles.stat} key={s.value}>
              <strong>{s.value}</strong>
              <span>{s.label}</span>
            </div>
          ))}
        </div>
        <p className={`${styles.note} ${styles.statsNote}`}>
          Measured on a 69-panel chapter of The Mafia Nanny, 28 Sep 2026, from the app’s own usage log. Longer chapters and
          other models change these.
        </p>
      </div>
    </section>
  );
}
