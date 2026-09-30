import styles from "./home.module.css";
import { NarratorTabs } from "./NarratorTabs";

export function Narrators() {
  return (
    <section className={styles.sheet} id="narrators">
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <div className={styles.eyebrow}>Narrators · press Hear it</div>
            <h2 className={styles.h2}>A voice for every kind of story.</h2>
          </div>
          <p>
            A fight, a confession and a joke shouldn’t sound the same. Each narrator retells what characters said instead of
            reading the speech bubbles aloud, the way the big recap channels do.
          </p>
        </div>
        <NarratorTabs />
      </div>
    </section>
  );
}
