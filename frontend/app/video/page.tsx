import type { Metadata } from "next";
import { Suspense } from "react";
import { VideoPage } from "@/components/pages/video";

export const metadata: Metadata = { title: "Video analysis" };

export default function Page() {
  return (
    <Suspense fallback={<p className="label text-muted">Loading…</p>}>
      <VideoPage />
    </Suspense>
  );
}
