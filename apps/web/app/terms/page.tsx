import type { Metadata } from "next";
import Link from "next/link";
import { ContentPage, humanDate, prose } from "@/components/ContentPage";
import { SITE } from "@/lib/site";

const UPDATED = "2026-10-26";

export const metadata: Metadata = {
  title: "Terms",
  description: "The terms for using Narrator and its closed beta.",
  alternates: { canonical: "/terms" },
};

export default function Terms() {
  return (
    <ContentPage>
      <h1 className={prose.h1}>Terms</h1>
      <p className={prose.meta}>Last updated {humanDate(UPDATED)}</p>
      <p className={prose.p}>
        These terms cover the Narrator desktop app, this website and your Narrator account. By using them you agree to these terms.
      </p>
      <p className={prose.p}>
        You must be at least 13 to use Narrator. If you are under 18, you need a parent or guardian&apos;s permission.
      </p>

      <h2 className={prose.h2}>The beta</h2>
      <p className={prose.p}>
        Narrator is in closed beta. Features can change or be removed, and things can break. We may end the beta, or your access to it, at
        any time. Keep copies of anything you can&apos;t afford to lose.
      </p>

      <h2 className={prose.h2}>Your content and your rights to it</h2>
      <p className={prose.p}>
        You choose the chapters you narrate, and you are responsible for having the right to use them, including when you publish the
        videos. Narrator doesn&apos;t host, sell or distribute comics. The videos you make are yours.
      </p>
      <p className={prose.p}>
        Scripts and voices written by an AI model may not be protected by copyright everywhere, and a model can write something close to
        what it wrote for someone else. Treat what you publish as your own responsibility.
      </p>
      <p className={prose.p}>
        If you are a creator and believe a Narrator user is misusing your work, contact the person who published it and the platform it is
        on. You can also tell us at{" "}
        <a href={`mailto:${SITE.email}`} className={prose.link}>
          {SITE.email}
        </a>
        .
      </p>

      <h2 className={prose.h2}>Sexual and mature content</h2>
      <p className={prose.p}>
        Many comics contain violence, nudity or sexual scenes, and Narrator narrates what is in the chapter you give it. If a chapter has
        sexual or mature content, the script, voice and video can too. Check every video before you publish it, and follow the age and
        content rules of the platform you post to.
      </p>
      <p className={prose.p}>
        Never use Narrator with sexual content involving minors, or with real people who have not agreed to it. We will end the account of
        anyone who does.
      </p>

      <h2 className={prose.h2}>Your AI keys and costs</h2>
      <p className={prose.p}>
        Narrator uses AI providers you choose, with your own keys or your own Claude or ChatGPT plan. Your use of those services is between
        you and the provider, under their terms, and they bill you directly. Your keys are stored on your computer. Cost figures in the app
        and on this site are estimates.
      </p>
      <p className={prose.p}>
        You pay for every token your runs use, including runs that fail, are stopped, or that you redo. We are not responsible for those
        costs. Set a spending limit with your provider if you want a hard cap.
      </p>

      <h2 className={prose.h2}>Quality of the output</h2>
      <p className={prose.p}>
        The script, the names and the picture descriptions are written by the AI model you choose, and how accurate and how good they are
        depends on that model. Any model can get a character, a scene or a fact wrong, or write something you would not publish. We are not
        responsible for poor or wrong output, so review it before you post.
      </p>

      <h2 className={prose.h2}>Using the app</h2>
      <p className={prose.p}>
        We give you a personal, non-transferable licence to install and use Narrator, including to make videos you earn money from. The app,
        its models and this website stay ours.
      </p>

      <h2 className={prose.h2}>Using Narrator fairly</h2>
      <ul className={prose.list}>
        <li>Don&apos;t use Narrator to break the law or anyone&apos;s rights.</li>
        <li>Don&apos;t try to get around the sign-in, share your account or invite, or take apart the app&apos;s models.</li>
        <li>Don&apos;t overload or attack our servers.</li>
        <li>Don&apos;t copy, resell or redistribute the app or its models.</li>
      </ul>

      <h2 className={prose.h2}>Your account</h2>
      <p className={prose.p}>
        Keep your sign-in to yourself. You can delete your account at any time from the{" "}
        <Link href="/account" className={prose.link}>
          account page
        </Link>
        . What we collect is described in the{" "}
        <Link href="/privacy" className={prose.link}>
          privacy page
        </Link>
        .
      </p>

      <h2 className={prose.h2}>Other services</h2>
      <p className={prose.p}>
        Narrator connects to services we don&apos;t run: comic sources like MangaDex and Webtoons, AI providers, and Claude Code or Codex.
        Each has its own terms, which you agree to with them. They can change or stop working, and we are not responsible for them.
      </p>

      <h2 className={prose.h2}>Feedback</h2>
      <p className={prose.p}>
        If you send us ideas or bug reports, we may use them to improve Narrator without owing you anything for them.
      </p>

      <h2 className={prose.h2}>No warranty</h2>
      <p className={prose.p}>
        Narrator is provided as it is, without warranties of any kind. As far as the law allows, we are not liable for indirect or
        consequential losses, lost data or lost income from using it, and our total liability to you is limited to the greater of what you
        paid us in the last 12 months or US$50.
      </p>

      <h2 className={prose.h2}>If someone makes a claim</h2>
      <p className={prose.p}>
        If someone makes a claim against us because of the videos you publish or how you used Narrator, for example a rights holder, you
        agree to cover our reasonable costs and losses from that claim.
      </p>

      <h2 className={prose.h2}>Changes</h2>
      <p className={prose.p}>
        We may update these terms. The date at the top shows the latest version, and we will tell beta users by email about any big change.
      </p>

      <h2 className={prose.h2}>Contact</h2>
      <p className={prose.p}>
        <a href={`mailto:${SITE.email}`} className={prose.link}>
          {SITE.email}
        </a>
      </p>

      <h2 className={prose.h2}>Open-source models</h2>
      <p className={prose.p}>
        Narrator times its subtitles with a speech model based on{" "}
        <a href="https://huggingface.co/nvidia/parakeet-tdt_ctc-110m" className={prose.link}>
          parakeet-tdt_ctc-110m
        </a>{" "}
        by NVIDIA, used under the{" "}
        <a href="https://creativecommons.org/licenses/by/4.0/" className={prose.link}>
          Creative Commons Attribution 4.0 licence (CC BY 4.0)
        </a>
        . We use the Hugging Face port ctaguchi/parakeet-hf-ctc-110m-en, which we checked against NVIDIA&apos;s weights. We changed it: we
        converted it to ONNX and quantized it to int8. NVIDIA does not endorse Narrator.
      </p>
    </ContentPage>
  );
}
