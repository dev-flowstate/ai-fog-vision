import type { Metadata } from "next";
import { LivePage } from "@/components/pages/live";

export const metadata: Metadata = { title: "Live camera" };

export default function Page() {
  return <LivePage />;
}
