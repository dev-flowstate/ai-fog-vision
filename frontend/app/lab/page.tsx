import type { Metadata } from "next";
import { LabPage } from "@/components/pages/lab";

export const metadata: Metadata = { title: "Vision Lab" };

export default function Page() {
  return <LabPage />;
}
