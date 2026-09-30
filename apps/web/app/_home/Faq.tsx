import styles from "./home.module.css";
import { FAQ } from "./data";

export function Faq() {
  return (
    <section className={styles.sheet} id="faq">
      <div className={`${styles.wrap} ${styles.faq}`}>
        <div>
          <div className={styles.eyebrow}>FAQ</div>
          <h2 className={styles.h2}>Questions before you apply.</h2>
        </div>
        <div className={styles.qs}>
          {FAQ.map(({ q, a }, i) => (
            <details key={q} open={i === 0}>
              <summary>{q}</summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
