import styles from "./home.module.css";
import { COMPARE } from "./data";

export function Compare() {
  return (
    <section className={styles.sheet} id="compare">
      <div className={styles.wrap}>
        <div className={styles.head}>
          <div>
            <div className={styles.eyebrow}>Compare</div>
            <h2 className={styles.h2}>Four ways to make tonight’s recap.</h2>
          </div>
          <p>Recap channels win by posting fast and keeping it good. Here is what each way costs you.</p>
        </div>
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">
                  <span className={styles.visuallyHidden}>Question</span>
                </th>
                {COMPARE.cols.map((c) => (
                  <th scope="col" key={c.name}>
                    {c.name}
                    <small>{c.sub}</small>
                  </th>
                ))}
                <th scope="col" className={styles.us}>
                  Narrator
                  <small>on your computer</small>
                </th>
              </tr>
            </thead>
            <tbody>
              {COMPARE.rows.map((r) => (
                <tr key={r.k}>
                  <th scope="row">{r.k}</th>
                  {r.v.map((v, i) => (
                    <td key={i}>{v}</td>
                  ))}
                  <td className={styles.us}>{r.us}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className={styles.note} style={{ marginTop: 14 }}>
          Prices from public listings, September 2026. On a phone, scroll the table sideways.
        </p>
      </div>
    </section>
  );
}
