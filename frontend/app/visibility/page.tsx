import type { Metadata } from "next";
import { VisibilityPage } from "@/components/pages/visibility";

export const metadata: Metadata = { title: "Visibility monitor" };

export default function Page() {
  return <VisibilityPage />;
}
