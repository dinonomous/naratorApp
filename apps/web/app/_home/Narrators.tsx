import styles from "./home.module.css";
import { NARRATORS } from "./data";

export function Narrators() {
  return (
    <section className={styles.sheet} id="narrators">
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <div className={styles.eyebrow}>Narrators</div>
            <h2 className={styles.h2}>A voice for every kind of story.</h2>
          </div>
          <p>
            A fight, a confession and a joke shouldn’t sound the same. Pick the narrator that fits the series, in English or
            Hindi. Each one retells the story instead of reading the speech bubbles aloud.
          </p>
        </div>
        <ul className={styles.narrGrid}>
          {NARRATORS.map((n) => (
            <li className={styles.narrCard} key={n.id}>
              <div>
                <h3 className={styles.tabName}>{n.name}</h3>
                <span className={styles.tabGenre}>{n.genre}</span>
              </div>
              <p className={styles.voiceLine}>{n.voice}</p>
              <blockquote className={styles.cap}>“{n.sample}”</blockquote>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
