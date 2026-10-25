import type { Metadata } from "next";

// The desktop sign-in hand-off page: nothing here to rank.
export const metadata: Metadata = { title: "Signed in", robots: { index: false, follow: false } };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
