import styles from "./home.module.css";
import { LoopVideo } from "./media";

const FEATURES = [
  {
    title: "Music that fits the mood",
    body: "Tag tracks from your own library as tense, tender or triumphant. Narrator scores each scene and keeps it under the voice.",
  },
  { title: "Camera moves", body: "Push in, pull back, sweep or pan on every panel. Pick them yourself or let Narrator mix them." },
  { title: "Sound effects", body: "Drop a hit or an ambience anywhere on the timeline. Sounds can run across cuts." },
  {
    title: "Subtitles and thumbnails",
    body: "A subtitle file timed to the voice, and a click-ready thumbnail built from the chapter’s hook.",
  },
  {
    title: "A voice that’s yours",
    body: "Blend two voices, then set the speed and the pauses for every mood. One for the app, or one per series.",
  },
  { title: "Your watermark", body: "Your logo or channel name on every clip, placed where you want it." },
  { title: "Long recaps", body: "Stitch any run of chapters into one video, finished with your end credits." },
  {
    title: "Cold opens",
    body: "A long recap can open on a scene from deep inside it, then rewind to where it all began.",
  },
];

export function EditingRoom() {
  return (
    <section className={`${styles.sheet} ${styles.sheetDark}`}>
      <div className={`${styles.wrap} ${styles.room}`}>
        <div>
          <div className={styles.eyebrow}>The editor</div>
          <h2 className={styles.h2}>Want to change something? You can change all of it.</h2>
        </div>
        <ul className={styles.feats}>
          {FEATURES.map((f) => (
            <li key={f.title}>
              <b>{f.title}</b>
              <span>{f.body}</span>
            </li>
          ))}
        </ul>
        <div className={styles.frameDark}>
          <LoopVideo src="/home/editor.mp4" poster="/home/editor.jpg" w={1920} h={1080} label="The Narrator editor" />
        </div>
      </div>
    </section>
  );
}
