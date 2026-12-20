import type { Metadata } from "next";
import { ImagePage } from "@/components/pages/image";

export const metadata: Metadata = { title: "Image analysis" };

export default function Page() {
  return <ImagePage />;
}
