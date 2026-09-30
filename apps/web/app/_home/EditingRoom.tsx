import styles from "./home.module.css";
import { LoopVideo } from "./media";

const FEATURES = [
  { title: "Music that fits the mood", body: "Tag tracks from your own library as tense, tender or triumphant. Narrator scores each scene and keeps it under the voice." },
  { title: "Camera moves", body: "Push in, pull back, sweep or pan on every panel. Pick them yourself or let Narrator mix them." },
  { title: "Sound effects", body: "Drop a hit or an ambience anywhere on the timeline. Sounds can run across cuts." },
  { title: "Subtitles and thumbnails", body: "A subtitle file timed to the voice, and a thumbnail drawn from the chapter’s biggest moment." },
];

export function EditingRoom() {
  return (
    <section className={`${styles.sheet} ${styles.sheetDark}`}>
      <div className={`${styles.wrap} ${styles.room}`}>
        <div>
          <div className={styles.eyebrow}>The editor</div>
          <h2 className={styles.h2}>Want to change something? You can change all of it.</h2>
          <ul className={styles.feats}>
            {FEATURES.map((f) => (
              <li key={f.title}>
                <b>{f.title}</b>
                <span>{f.body}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className={styles.frameDark}>
          <LoopVideo src="/home/app-editor.mp4" poster="/home/app-editor.jpg" w={966} h={900} label="Screen recording: the editor playing Return of the Mad Demon, chapter 1" />
        </div>
      </div>
    </section>
  );
}
