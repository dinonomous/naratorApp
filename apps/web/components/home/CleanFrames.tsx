"use client";

import { useState, type CSSProperties } from "react";
import styles from "./home.module.css";
import { CLEAN } from "./data";

const POINTS = [
  { title: "Any lettering, any script", body: "Speech, captions and sound effects, in English, Korean or Chinese." },
  { title: "Faces are never touched", body: "Only the words are painted out. The art around them is redrawn to match." },
  { title: "Your call, panel by panel", body: "Turn it on for a series, and keep the text on any panel you want." },
];

/** Before and after the clean stage, with a native range input as the divider: drag, click or use the arrow keys. */
function Compare({ id, label }: { id: string; label: string }) {
  const [pos, setPos] = useState<number | null>(null);
  return (
    <div
      className={`${styles.compare} ${pos === null ? styles.compareIdle : ""}`}
      style={pos === null ? undefined : ({ "--pos": `${pos}%` } as CSSProperties)}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- two stacked layers of one frame */}
      <img src={`/home/clean-${id}-after.webp`} alt={`${label}, with the lettering removed`} width={640} height={360} />
      {/* eslint-disable-next-line @next/next/no-img-element -- two stacked layers of one frame */}
      <img className={styles.compareBefore} src={`/home/clean-${id}-before.webp`} alt="" width={640} height={360} />
      <span className={`${styles.compareTag} ${styles.compareTagL}`}>Original</span>
      <span className={`${styles.compareTag} ${styles.compareTagR}`}>In your video</span>
      <i className={styles.compareHandle} aria-hidden="true" />
      <input
        type="range"
        min={0}
        max={100}
        value={pos ?? 50}
        onChange={(e) => setPos(Number(e.target.value))}
        aria-label="Drag to compare the original panel with the cleaned frame"
      />
    </div>
  );
}

export function CleanFrames() {
  const [active, setActive] = useState(CLEAN[0]);
  return (
    <section className={styles.sheet} id="clean">
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <div className={styles.eyebrow}>Text removal</div>
            <h2 className={styles.h2}>The lettering comes off. The art stays.</h2>
          </div>
          <p>
            Your narrator already tells the story, so the video doesn’t need the speech bubbles reading it twice. Narrator paints the text
            out of every frame, right on your computer, and leaves clean art behind.
          </p>
        </div>
        <div className={styles.clean}>
          <div className={styles.mount} style={{ background: "var(--video-bg)" }}>
            <Compare key={active.id} {...active} />
            <div className={styles.cleanPicks} role="group" aria-label="Examples">
              {CLEAN.map((c) => (
                <button
                  type="button"
                  key={c.id}
                  aria-pressed={c.id === active.id}
                  onClick={() => setActive(c)}
                  className={styles.cleanPick}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- 64px chip */}
                  <img src={`/home/clean-${c.id}-before.webp`} alt="" width={64} height={36} />
                  {c.label}
                </button>
              ))}
            </div>
          </div>
          <ul className={styles.cleanPoints}>
            {POINTS.map((p) => (
              <li key={p.title}>
                <b>{p.title}</b>
                <span>{p.body}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
