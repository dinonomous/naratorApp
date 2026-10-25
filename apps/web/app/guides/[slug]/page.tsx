import type { Metadata, ResolvingMetadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BetaCta, ContentPage, humanDate, prose } from "@/components/ContentPage";
import { GUIDES } from "@/lib/guides";
import { JsonLd, SITE } from "@/lib/site";

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;
export const generateStaticParams = () => GUIDES.map(({ slug }) => ({ slug }));

const guideFor = async (params: Props["params"]) => {
  const { slug } = await params;
  return GUIDES.find((g) => g.slug === slug);
};

// A page's openGraph replaces its parent's whole object, so the root share image and site name are carried over.
export async function generateMetadata({ params }: Props, parent: ResolvingMetadata): Promise<Metadata> {
  const g = await guideFor(params);
  if (!g) return {};
  const og = (await parent).openGraph;
  const path = `/guides/${g.slug}`;
  return {
    title: g.title,
    description: g.description,
    alternates: { canonical: path },
    openGraph: {
      type: "article",
      url: path,
      title: g.title,
      description: g.description,
      modifiedTime: g.updated,
      siteName: og?.siteName,
      images: og?.images,
    },
  };
}

export default async function GuidePage({ params }: Props) {
  const g = await guideFor(params);
  if (!g) notFound();
  const url = `${SITE.url}/guides/${g.slug}`;

  return (
    <ContentPage>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "Article",
          headline: g.title,
          description: g.description,
          dateModified: g.updated,
          mainEntityOfPage: url,
          author: { "@type": "Person", name: SITE.author },
          publisher: { "@type": "Organization", name: SITE.name, url: SITE.url, logo: `${SITE.url}/icon.png` },
        }}
      />
      <p className="text-sm text-muted-foreground">
        <Link href="/guides" className={prose.link}>
          Guides
        </Link>
      </p>
      <h1 className={`${prose.h1} mt-3`}>{g.title}</h1>
      <p className={prose.meta}>Updated {humanDate(g.updated)}</p>
      <p className={prose.lede}>{g.answer}</p>

      {g.sections.map((s) => (
        <section key={s.h}>
          <h2 className={prose.h2}>{s.h}</h2>
          {s.table ? (
            <div className="mt-4 overflow-x-auto rounded-xl border bg-[var(--paper)]">
              <table className="w-full text-left text-sm">
                <thead className="text-foreground">
                  <tr>
                    {s.table.head.map((h, i) => (
                      <th key={i} scope="col" className="px-3 py-2 font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {s.table.rows.map(([k, ...cells]) => (
                    <tr key={k} className="border-t align-top">
                      <th scope="row" className="px-3 py-2 font-semibold text-foreground">
                        {k}
                      </th>
                      {cells.map((c, i) => (
                        <td key={i} className="px-3 py-2 text-muted-foreground">
                          {c}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {s.p?.map((p) => (
            <p key={p} className={prose.p}>
              {p}
            </p>
          ))}
          {s.list ? (
            <ul className={prose.list}>
              {s.list.map((li) => (
                <li key={li}>{li}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ))}
      <BetaCta />
    </ContentPage>
  );
}
