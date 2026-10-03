import type { Metadata } from "next";
import { BetaForm } from "@/components/beta/BetaForm";

export const metadata: Metadata = {
  title: "Join the Narrator beta",
  description: "Ten quick questions and we'll send you an invite with the next batch of closed-beta testers.",
};

export default function Beta() {
  return <BetaForm />;
}
