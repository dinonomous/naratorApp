import Image from "next/image";
import styles from "./home.module.css";
import { LoopVideo } from "./media";
import { RenderDemo } from "./RenderDemo";
import { STEPS, type Media, type Step } from "./data";

function StepText({ n, title, pitch, note }: Pick<Step, "n" | "title" | "pitch" | "note">) {
  return (
    <div className={styles.stepText}>
      <span className={styles.stepNum}>{n}</span>
      <h3>{title}</h3>
      <p className={styles.pitch}>{pitch}</p>
      {note && <p className={styles.stepNote}>{note}</p>}
    </div>
  );
}

function StepMedia({ media, label }: { media: Media; label: string }) {
  return media.kind === "video" ? (
    <LoopVideo src={media.src} poster={media.poster} w={1920} h={1080} label={label} />
  ) : (
    <Image src={media.src} alt={label} width={1920} height={1080} sizes="(max-width: 1000px) 100vw, 700px" />
  );
}

export function HowItWorks() {
  return (
    <section className={styles.sheet} id="how">
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <div className={styles.eyebrow}>How it works</div>
            <h2 className={styles.h2}>From new chapter to upload, on autopilot.</h2>
          </div>
          <p>
            Every step runs on its own, from finding the chapter to drawing the thumbnail. Step in and edit anything you like, or don’t.
          </p>
        </div>

        <div className={styles.steps}>
          {STEPS.map((s) => (
            <article className={styles.step} key={s.n}>
              <StepText {...s} />
              <div className={styles.mount} style={{ background: s.tint }}>
                <div className={styles.frame}>
                  <StepMedia media={s.media} label={s.title} />
                </div>
              </div>
            </article>
          ))}

          <article className={styles.step}>
            <StepText
              n={5}
              title="Voiced, scored and rendered"
              pitch="Natural voices, clean art with the lettering painted out, camera moves on every panel, music that fits the mood and subtitles timed to the word. What comes out is a 1080p video, with your logo on it if you like, ready to upload."
            />
            <div className={styles.mount} style={{ background: "var(--video-bg)" }}>
              <RenderDemo />
            </div>
          </article>

          <article className={styles.step}>
            <StepText
              n={6}
              title="Thumbnails built for the click"
              pitch="Intelligent hook extraction finds the moment that sells the chapter, and the thumbnail is generated around it, optimised for click-through. Every image is then checked, and anything blocking the shot is repainted."
            />
            <div className={styles.mount} style={{ background: "var(--narr-bg)" }}>
              <div className={styles.frame}>
                <StepMedia
                  media={{ kind: "video", src: "/home/step-6-thumbnail.mp4", poster: "/home/step-6-thumbnail.jpg" }}
                  label="Thumbnails built for the click"
                />
              </div>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
