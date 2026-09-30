import Image from "next/image";
import styles from "./home.module.css";
import { LoopVideo } from "./media";
import { STEPS, type Step } from "./data";

function Clock() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

function StepText({ n, title, you, narrator, time, stop }: Pick<Step, "n" | "title" | "you" | "narrator" | "time" | "stop">) {
  return (
    <div className={styles.stepText}>
      <span className={styles.stepNum}>{n}</span>
      <h3>{title}</h3>
      <dl className={styles.roles}>
        <dt>You</dt>
        <dd>{you}</dd>
        <dt>Narrator</dt>
        <dd className={styles.says}>{narrator}</dd>
      </dl>
      <div className={styles.stepFoot}>
        <span className={styles.time}>
          <Clock />
          {time}
        </span>
        {stop && (
          <span className={styles.stop}>
            <span className={styles.squig} aria-hidden="true" />
            Stops here so you can check
          </span>
        )}
      </div>
    </div>
  );
}

export function HowItWorks() {
  return (
    <section className={styles.sheet} id="how">
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <div className={styles.eyebrow}>How it works · real screens from the app</div>
            <h2 className={styles.h2}>Five steps. Two of them are yours.</h2>
          </div>
          <p>
            Narrator does the slow parts: cutting, reading, writing, voicing and editing. It stops twice so you can check
            its work before any AI is paid for.
          </p>
        </div>

        <div className={styles.steps}>
          {STEPS.map((s) => (
            <article className={styles.step} key={s.n}>
              <StepText {...s} />
              <div className={styles.mount} style={{ background: s.tint }}>
                <div className={styles.frame}>
                  {s.media.kind === "video" ? (
                    <LoopVideo src={s.media.src} poster={s.media.poster} w={s.media.w} h={s.media.h} label={`Screen recording: ${s.title}`} />
                  ) : (
                    <Image src={s.media.src} alt={`Screenshot: ${s.title}`} width={s.media.w} height={s.media.h} sizes="(max-width: 1000px) 100vw, 700px" />
                  )}
                </div>
              </div>
            </article>
          ))}

          <article className={styles.step}>
            <StepText
              n={5}
              title="Voice and render"
              you="Upload it."
              narrator="Voices every line, adds camera moves and music that fits the mood, and renders the video with subtitles."
              time="5 min 37 s"
            />
            <div className={styles.mount} style={{ background: "var(--video-bg)" }}>
              <div className={styles.frame}>
                <Image src="/home/narrator-descent.jpg" alt="A frame from Rendezvous chapter 1, rendered by Narrator" width={960} height={540} sizes="(max-width: 1000px) 100vw, 700px" />
              </div>
              <div className={styles.outFiles}>
                <span>
                  <b>MP4</b>1080p video
                </span>
                <span>
                  <b>SRT</b>YouTube subtitles
                </span>
                <span>
                  <b>PNG</b>Thumbnail
                </span>
              </div>
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}
