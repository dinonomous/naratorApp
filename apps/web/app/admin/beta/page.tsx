import type { Metadata } from "next";
import { AdminBeta } from "@/components/admin/AdminBeta";

export const metadata: Metadata = {
  title: "Beta applications",
  robots: { index: false, follow: false },
};

export default function AdminBetaPage() {
  return <AdminBeta />;
}
