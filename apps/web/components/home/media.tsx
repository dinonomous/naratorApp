"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import styles from "./home.module.css";
import type { Cue } from "./data";

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Plays a muted clip only while it is on screen, so off-screen videos cost nothing. */
function useAutoplayInView(ref: RefObject<HTMLVideoElement | null>) {
  useEffect(() => {
    const video = ref.current;
    if (!video || prefersReducedMotion()) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) video.play().catch(() => {});
        else video.pause();
      },
      { threshold: 0.35 },
    );
    io.observe(video);
    return () => io.disconnect();
  }, [ref]);
}

/** A silent screen recording from the app, looping while visible. */
export function LoopVideo({ src, poster, w, h, label }: { src: string; poster: string; w: number; h: number; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useAutoplayInView(ref);
  return <video ref={ref} src={src} poster={poster} width={w} height={h} muted loop playsInline preload="none" aria-label={label} />;
}

function SpeakerIcon({ on }: { on: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M11 5 6 9H2v6h4l5 4V5z" />
      {on ? <path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14" /> : <path d="m22 9-6 6M16 9l6 6" />}
    </svg>
  );
}

/**
 * A narrated clip with its subtitles. Starts muted (browsers only autoplay silent
 * video); "Hear it" restarts it from the top with sound so the first word lands.
 * Give it a `key` per clip so a new clip starts silent, from its first line.
 */
export function CaptionedPlayer({
  src,
  poster,
  cues,
  label,
  onCue,
  onTime,
}: {
  src: string;
  poster: string;
  cues: Cue[];
  label: string;
  onCue?: (index: number) => void;
  /** Playback position as a 0–1 fraction of the clip. */
  onTime?: (fraction: number) => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [muted, setMuted] = useState(true);
  const [cue, setCue] = useState(0);
  useAutoplayInView(ref);

  function handleTime() {
    const t = ref.current?.currentTime ?? 0;
    const d = ref.current?.duration;
    if (onTime && d) onTime(t / d);
    const i = Math.max(
      0,
      cues.findLastIndex((c) => t >= c.start - 0.05),
    );
    if (i !== cue) {
      setCue(i);
      onCue?.(i);
    }
  }

  function toggleSound() {
    const video = ref.current;
    if (!video) return;
    const turnOn = muted;
    // React doesn't keep the `muted` attribute in sync after mount; set the property.
    video.muted = !turnOn;
    if (turnOn) {
      video.currentTime = 0;
      video.play().catch(() => {});
    }
    setMuted(!turnOn);
  }

  return (
    <div className={styles.player}>
      <video
        ref={ref}
        src={src}
        poster={poster}
        muted={muted}
        loop
        playsInline
        preload="metadata"
        onTimeUpdate={handleTime}
        aria-label={label}
      />
      <p className={styles.sub} aria-live="off">
        <span>{cues[cue]?.text}</span>
      </p>
      <button type="button" className={`${styles.sound} ${muted ? "" : styles.soundOn}`} onClick={toggleSound} aria-pressed={!muted}>
        <SpeakerIcon on={!muted} />
        {muted ? "Hear it" : "Sound on"}
      </button>
    </div>
  );
}
