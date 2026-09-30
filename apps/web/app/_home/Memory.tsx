import Image from "next/image";
import styles from "./home.module.css";
import { CAST, STORY } from "./data";

export function Memory() {
  return (
    <section className={styles.sheet}>
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <div className={styles.eyebrow}>Memory · The Mafia Nanny, as the app knows it</div>
            <h2 className={styles.h2}>Chapter 37 remembers chapter 1.</h2>
          </div>
          <p>
            Narrator learns each face once and keeps a running account of the story. Names stay right, callbacks land, and a
            character who returns after twenty chapters is still recognised.
          </p>
        </div>
        <div className={styles.mem}>
          <div>
            <div className={styles.castGrid}>
              {CAST.map((c) => (
                <div className={styles.face} key={c.id}>
                  <Image src={`/home/cast-${c.id}-0.webp`} alt={c.name} width={320} height={320} sizes="200px" />
                  <div>
                    <strong>{c.name}</strong>
                    <small>in {c.chapters} chapters</small>
                  </div>
                  <div className={styles.refs} aria-hidden="true">
                    {Array.from({ length: c.faces - 1 }, (_, i) => (
                      <Image key={i} src={`/home/cast-${c.id}-${i + 1}.webp`} alt="" width={128} height={128} sizes="26px" />
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <p className={styles.memNote}>
              Every face above was found and named by Narrator across 37 chapters. You name a newcomer once; it does the rest.
            </p>
          </div>
          <div>
            <div className={styles.eyebrow}>The story so far, as Narrator keeps it</div>
            <p className={styles.cap}>{STORY.summary}</p>
            <div className={styles.eyebrow} style={{ marginTop: 24 }}>
              Threads it’s waiting to pay off
            </div>
            <ul className={styles.hooks}>
              {STORY.hooks.map((h) => (
                <li key={h}>{h}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}
