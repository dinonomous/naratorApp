import Link from "next/link";
import styles from "./home.module.css";

const BARS = [
  { name: "Narrator", width: 14.3, value: "~$20", note: "AI usage, no cap", us: true },
  { name: "MagaRecap", width: 35, value: "$49", note: "Plus plan, ~120 chapters of scripts" },
  { name: "RecapManga", width: 35, more: 9, value: "$49 +", note: "S-Class covers ~90, then top-ups" },
  { name: "FluxNote", width: 100, value: "$140", note: "Ultra plan, 150 videos, generated art" },
];

export function Pricing() {
  return (
    <section className={styles.sheet} id="pricing">
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <div className={styles.eyebrow}>Pricing · bring your own model</div>
            <h2 className={styles.h2}>Go wild. Pay only for what you use.</h2>
          </div>
          <p>
            Plug in your own AI key, choose the model for each step, and pay the provider directly at their price. No credits, no plan that
            runs out mid-month, no cap on chapters.
          </p>
        </div>

        <ul className={styles.bullets}>
          <li>No chapter limit. We never count them</li>
          <li>Panels, faces, English voice, text removal and video run free on your computer</li>
          <li>Already on Claude or ChatGPT? Run chapters from Claude Code or Codex on that plan</li>
          <li>
            <span>
              <Link href="/beta">Join the beta</Link> and bring any key you already have
            </span>
          </li>
        </ul>

        <figure className={styles.chart}>
          <figcaption>
            <b>A busy month: 100 chapters.</b> What it takes to cover them.
          </figcaption>
          <div className={styles.bars}>
            {BARS.map((b) => (
              <div className={styles.bar} key={b.name} title={`${b.name}: ${b.value}, ${b.note}`}>
                <span>{b.name}</span>
                <div className={styles.track}>
                  <i className={b.us ? styles.usBar : ""} style={{ width: `${b.width}%` }} />
                  {b.more ? <i className={styles.moreBar} style={{ width: `${b.more}%` }} /> : null}
                </div>
                <span className={styles.val}>
                  {b.value}
                  <small>{b.note}</small>
                </span>
              </div>
            ))}
            <div className={styles.bar} aria-hidden="true">
              <span />
              <div className={styles.ticks}>
                <span>$0</span>
                <span>$35</span>
                <span>$70</span>
                <span>$105</span>
                <span>$140</span>
              </div>
              <span />
            </div>
          </div>
          <p className={styles.note} style={{ marginTop: 16 }}>
            Competitor plans as publicly listed. Narrator’s figure is AI usage with the default models.
          </p>
        </figure>
      </div>
    </section>
  );
}
