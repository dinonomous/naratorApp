import Image from "next/image";
import styles from "./home.module.css";
import { CAST, HOOKS } from "./data";

export function Memory() {
  return (
    <section className={styles.sheet}>
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <div className={styles.eyebrow}>Story memory</div>
            <h2 className={styles.h2}>Chapter 200 still remembers chapter 1.</h2>
          </div>
          <p>
            Narrator keeps a living memory of every series: who everyone is, what they’ve done and which threads are still open. Callbacks
            land, and a character who returns fifty chapters later is still recognised.
          </p>
        </div>
        <div className={styles.mem}>
          <div>
            <div className={styles.castGrid}>
              {CAST.map((c) => (
                <div className={styles.face} key={c.id}>
                  <Image src={`/home/cast-${c.id}-0.webp`} alt={c.name} width={320} height={320} sizes="200px" />
                  <strong>{c.name}</strong>
                  <div className={styles.refs} aria-hidden="true">
                    {Array.from({ length: c.faces - 1 }, (_, i) => (
                      <Image key={i} src={`/home/cast-${c.id}-${i + 1}.webp`} alt="" width={128} height={128} sizes="26px" />
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <p className={styles.memNote}>Named once, then found and matched automatically in every chapter.</p>
          </div>
          <div>
            <div className={styles.eyebrow}>Threads it set up, then paid off</div>
            <ul className={styles.hooks}>
              {HOOKS.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}
