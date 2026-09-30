import Image from "next/image";
import styles from "./home.module.css";
import { RECAPS } from "./data";

export function LongRecaps() {
  return (
    <section className={styles.sheet}>
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <div className={styles.eyebrow}>Long recaps · thumbnails made by Narrator</div>
            <h2 className={styles.h2}>Six chapters. One video. Thumbnail included.</h2>
          </div>
          <p>
            Pick a range and Narrator stitches the chapters into one long recap with end credits and subtitles. It reads the
            whole arc to find the moment that sells it, then draws the thumbnail from that.
          </p>
        </div>
        <div className={styles.mosaic}>
          {RECAPS.map((r, i) => (
            <figure key={r.src} className={`${styles.tile} ${i === 0 ? styles.tileBig : ""}`}>
              <Image
                src={r.src}
                alt={`Thumbnail for The Mafia Nanny, ${r.label}`}
                width={960}
                height={540}
                sizes={i === 0 ? "(max-width: 1000px) 100vw, 600px" : "(max-width: 640px) 50vw, 300px"}
              />
              <figcaption>
                <span>{r.label}</span>
                <span>{r.length}</span>
              </figcaption>
            </figure>
          ))}
        </div>
      </div>
    </section>
  );
}
