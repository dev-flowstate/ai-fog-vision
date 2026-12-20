import type { Metadata } from "next";
import { LanesPage } from "@/components/pages/lanes";

export const metadata: Metadata = { title: "Lane assistance" };

export default function Page() {
  return <LanesPage />;
}
