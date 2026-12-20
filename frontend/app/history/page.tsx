import type { Metadata } from "next";
import { HistoryPage } from "@/components/pages/history";

export const metadata: Metadata = { title: "Detection history" };

export default function Page() {
  return <HistoryPage />;
}
