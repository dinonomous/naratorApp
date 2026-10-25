import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { SITE } from "@/lib/site";

export const alt = `${SITE.descriptor}. A chapter in, a narrated recap video out.`;
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// Built once at build time. The frame is the homepage hero's poster (Pepper&Carrot, CC BY 4.0, credited in the corner).
export default async function Image() {
  const [font, frame] = await Promise.all([
    readFile(join(process.cwd(), "assets/Figtree-Bold.ttf")),
    readFile(join(process.cwd(), "public/home/hero.jpg"), "base64"),
  ]);
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        background: "#f3f1ed",
        padding: 64,
        fontFamily: "Figtree",
        color: "#141414",
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: 520 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 18, fontSize: 40 }}>
          <div
            style={{
              width: 60,
              height: 60,
              borderRadius: 14,
              background: "#cf4528",
              color: "#fff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              transform: "rotate(-4deg)",
            }}
          >
            N
          </div>
          {SITE.name}
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <div style={{ fontSize: 66, lineHeight: 1.05, letterSpacing: -1.5 }}>Chapter in. Recap video out.</div>
          <div style={{ fontSize: 28, color: "#5c5a55", lineHeight: 1.3 }}>
            Manhwa recap video maker. About $0.20 a chapter on your own AI key.
          </div>
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", alignItems: "flex-end", marginLeft: 40, gap: 12 }}>
        <img
          src={`data:image/jpeg;base64,${frame}`}
          width={512}
          height={288}
          style={{ borderRadius: 18, border: "6px solid #fff" }}
          alt=""
        />
        <div style={{ fontSize: 15, color: "#8a877f" }}>Art: Pepper&amp;Carrot by David Revoy, CC BY 4.0</div>
      </div>
    </div>,
    { ...size, fonts: [{ name: "Figtree", data: font, weight: 700, style: "normal" }] },
  );
}
