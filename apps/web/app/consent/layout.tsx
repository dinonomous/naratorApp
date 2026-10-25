import type { Metadata } from "next";

// Nothing here to rank. Metadata lives in a layout because the page is a client component.
export const metadata: Metadata = { title: "Allow access", robots: { index: false, follow: false } };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
