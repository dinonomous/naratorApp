"use client";

import { useState } from "react";
import styles from "./home.module.css";
import { CaptionedPlayer } from "./media";
import { HERO, STRIP } from "./data";

/**
 * Chapter in, video out: the real strip scrolls to the panel being narrated and its
 * detected box lights up, while the rendered video plays that panel's line.
 */
export function HeroStage() {
  const [cue, setCue] = useState(0);
  const box = STRIP.boxes[cue];
  // translateY % is relative to the strip's own height, so the box tops line up exactly.
  const shift = Math.max(0, box.top - 3);

  return (
    <div className={styles.stage}>
      <div className={styles.strip} aria-hidden="true">
        <div className={styles.stripInner} style={{ transform: `translateY(-${shift}%)` }}>
          {/* eslint-disable-next-line @next/next/no-img-element -- decorative, sized by its container */}
          <img src={STRIP.src} alt="" width={400} height={3450} />
          {STRIP.boxes.map((b, i) => (
            <div
              key={i}
              className={`${styles.box} ${i === cue ? styles.boxOn : ""}`}
              style={{ top: `${b.top}%`, height: `${b.height}%` }}
            >
              <b>{i + 1}</b>
            </div>
          ))}
        </div>
        <div className={styles.stripLabel}>The chapter</div>
      </div>
      <div className={styles.playerCol}>
        <CaptionedPlayer
          src={HERO.src}
          poster={HERO.poster}
          cues={HERO.cues}
          label={`${HERO.series}, chapter ${HERO.chapter}, narrated by Narrator`}
          onCue={setCue}
        />
        <div className={styles.meta}>
          <span>
            <b>{HERO.series}</b> · Chapter {HERO.chapter} · narrated by {HERO.narrator}
          </span>
          <span>
            {HERO.panels} panels → {HERO.runtime} of video
          </span>
        </div>
      </div>
    </div>
  );
}
