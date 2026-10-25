import Link from "next/link";
import styles from "@/components/home/home.module.css";
import { Nav } from "@/components/home/Nav";
import { Footer } from "@/components/home/Footer";

/** The homepage's nav and footer around a column of reading text: guides, changelog, about, terms. */
export function ContentPage({ children }: { children: React.ReactNode }) {
  return (
    <div className={styles.site}>
      <Nav />
      <main className="mx-auto max-w-2xl px-4 py-16">{children}</main>
      <Footer />
    </div>
  );
}

export const prose = {
  h1: "font-serif text-4xl font-medium text-foreground",
  h2: "mt-10 text-xl font-semibold text-foreground",
  p: "mt-3 leading-relaxed text-muted-foreground",
  lede: "mt-4 text-lg leading-relaxed text-foreground",
  list: "mt-3 list-disc space-y-2 pl-5 leading-relaxed text-muted-foreground",
  meta: "mt-2 text-sm text-muted-foreground",
  link: "text-brand underline underline-offset-2",
};

export function BetaCta() {
  return (
    <p className={`${prose.p} mt-12 border-t pt-6`}>
      Narrator is in closed beta.{" "}
      <Link href="/beta" className={prose.link}>
        Join the beta
      </Link>{" "}
      and bring any AI key you already have.
    </p>
  );
}

export const humanDate = (iso: string) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
