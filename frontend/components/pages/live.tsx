"use client";

import { LiveView } from "@/components/live/live-view";
import { Notice, PageHeader } from "@/components/ui";
import { LanesPanel, ObjectsPanel, TimingsPanel, VisibilityPanel } from "@/components/vision/panels";
import { SAFETY_NOTICE, ms } from "@/lib/format";

export function LivePage() {
  return (
    <div className="space-y-6">
      <PageHeader index="02" title="Live camera">
        Your camera feed is sent to the inference server frame by frame. The enhanced view shows its real delay and is marked
        as not live when results fall behind.
      </PageHeader>
      <Notice tone="warn" title="Before you drive">
        {SAFETY_NOTICE} Set everything up while parked and use Drive view to avoid interacting with the screen.
      </Notice>
      <LiveView
        renderPanels={({ result, metrics }) => (
          <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
            <VisibilityPanel v={result?.visibility} compact />
            <LanesPanel lanes={result?.lanes} />
            <ObjectsPanel result={result} />
            <TimingsPanel result={result} extra={[["End-to-end", ms(metrics.latencyMs)], ["Network + encode", ms(metrics.networkMs)]]} />
          </div>
        )}
      />
    </div>
  );
}
