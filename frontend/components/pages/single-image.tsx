"use client";

import { useState, type ReactNode } from "react";
import { Crosshairs, Notice, Panel } from "@/components/ui";
import { Dropzone } from "@/components/vision/dropzone";
import { ApiError, absolute, api } from "@/lib/api";
import { pipelineOptions, useSettings } from "@/lib/settings";
import type { ImageAnalysis, PipelineOptions } from "@/lib/types";

/** Upload one image and render page-specific results (used by Lane and Visibility pages). */
export function SingleImageSource({
  overrides,
  render,
  overlay,
}: {
  overrides?: Partial<PipelineOptions>;
  render: (a: ImageAnalysis | null) => ReactNode;
  overlay?: (a: ImageAnalysis) => ReactNode;
}) {
  const settings = useSettings();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<ImageAnalysis | null>(null);

  const run = async (file: File) => {
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.append("file", file);
    form.append("options", JSON.stringify(pipelineOptions(settings, overrides)));
    form.append("save_history", String(settings.saveHistory));
    try {
      setAnalysis(await api<ImageAnalysis>("/api/analyze/image", { method: "POST", body: form }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const r = analysis?.result;
  return (
    <div className="space-y-4">
      <Dropzone accept="image/jpeg,image/png,image/webp" extensions={[".jpg", ".jpeg", ".png", ".webp"]} maxMb={20} disabled={busy} onFiles={([f]) => run(f)}>
        {busy ? "Processing…" : "Drop a road image to analyze"}
      </Dropzone>
      {error && <Notice tone="danger">{error}</Notice>}
      {analysis && r && (
        <Panel title="result.img" meta={`${r.width}×${r.height}`} bodyClassName="p-0">
          <div className="relative bg-viewport" style={{ aspectRatio: `${r.width} / ${r.height}` }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- dynamic backend result */}
            <img src={absolute(analysis.files.enhanced)} alt="Enhanced result" className="absolute inset-0 size-full object-fill" />
            {overlay?.(analysis)}
            <Crosshairs />
          </div>
        </Panel>
      )}
      {render(analysis)}
    </div>
  );
}
