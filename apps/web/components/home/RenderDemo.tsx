"use client";

import { useState } from "react";
import styles from "./home.module.css";
import { CaptionedPlayer } from "./media";
import { RENDER } from "./data";

/**
 * The video coming out: the rendered clip plays above a two-track timeline (its frames
 * and its real voice waveform), and the playhead and render bar follow the clip.
 */
export function RenderDemo() {
  const [at, setAt] = useState(0);
  const pct = `${(at * 100).toFixed(2)}%`;

  return (
    <div className={styles.render}>
      <CaptionedPlayer
        src={RENDER.src}
        poster={RENDER.poster}
        cues={RENDER.cues}
        label="A recap video rendered by Narrator"
        onTime={setAt}
      />
      <div className={styles.timeline} aria-hidden="true">
        <div className={styles.tlTrack}>
          <span>Video</span>
          <div className={styles.film} style={{ backgroundImage: `url(${RENDER.filmstrip})` }} />
        </div>
        <div className={styles.tlTrack}>
          <span>Voice</span>
          <div className={styles.wave}>
            {RENDER.peaks.map((p, i) => (
              <i key={i} className={i / RENDER.peaks.length < at ? styles.waveOn : ""} style={{ height: `${Math.max(6, p * 100)}%` }} />
            ))}
          </div>
        </div>
        <div className={styles.playhead} style={{ left: `calc(56px + (100% - 68px) * ${at})` }} />
      </div>
      <div className={styles.renderBar}>
        <div className={styles.renderLabel}>
          <b>Rendering 1080p</b>
          <span>{Math.round(at * 100)}%</span>
        </div>
        <div className={styles.renderTrack}>
          <i style={{ width: pct }} />
        </div>
        <div className={styles.outFiles}>
          <span>
            <b>MP4</b>1080p video
          </span>
          <span>
            <b>SRT</b>Subtitles
          </span>
          <span>
            <b>PNG</b>Thumbnail
          </span>
        </div>
      </div>
    </div>
  );
}
