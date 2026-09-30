"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import styles from "./home.module.css";
import { CaptionedPlayer } from "./media";
import { NARRATORS } from "./data";

export function NarratorTabs() {
  const [sel, setSel] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const cur = NARRATORS[sel];

  function onKey(e: KeyboardEvent) {
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    let next = step === undefined ? null : (sel + step + NARRATORS.length) % NARRATORS.length;
    if (e.key === "Home") next = 0;
    if (e.key === "End") next = NARRATORS.length - 1;
    if (next === null) return;
    e.preventDefault();
    setSel(next);
    tabs.current[next]?.focus();
  }

  return (
    <div className={styles.narr}>
      <div>
        <div className={styles.tabs} role="tablist" aria-label="Narrators" aria-orientation="vertical" onKeyDown={onKey}>
          {NARRATORS.map((n, i) => (
            <button
              key={n.id}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              id={`tab-${n.id}`}
              role="tab"
              type="button"
              aria-selected={i === sel}
              aria-controls="narr-panel"
              tabIndex={i === sel ? 0 : -1}
              className={`${styles.tab} ${i === sel ? styles.tabSel : ""}`}
              onClick={() => setSel(i)}
            >
              <span className={styles.tabName}>{n.name}</span>
              <span className={styles.tabGenre}>
                {n.genre} · {n.series}
              </span>
            </button>
          ))}
        </div>
        <p className={styles.more}>Also in the app: The Ghost for action and survival, The Herald for power fantasy.</p>
      </div>
      <div className={styles.narrPanel} id="narr-panel" role="tabpanel" aria-labelledby={`tab-${cur.id}`}>
        <CaptionedPlayer
          key={cur.id}
          src={cur.src}
          poster={cur.poster}
          cues={cur.cues}
          label={`${cur.series}, chapter ${cur.chapter}, narrated by ${cur.name}`}
        />
        <p className={styles.voiceLine}>{cur.voice}</p>
        <p className={styles.note}>
          {cur.series} · chapter {cur.chapter} · real output, unedited
        </p>
      </div>
    </div>
  );
}
