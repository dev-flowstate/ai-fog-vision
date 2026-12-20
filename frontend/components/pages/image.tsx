"use client";

import { useEffect, useState } from "react";
import { Download, Trash2, X } from "lucide-react";
import { Button, Empty, Notice, PageHeader, Panel, Toggle } from "@/components/ui";
import { CompareSlider } from "@/components/vision/compare-slider";
import { Dropzone } from "@/components/vision/dropzone";
import { OptionsPanel } from "@/components/vision/options-panel";
import { ALL_OVERLAYS, OverlaySvg, type OverlayToggles } from "@/components/vision/overlay";
import { LanesPanel, ObjectsPanel, TimingsPanel, VisibilityPanel } from "@/components/vision/panels";
import { ApiError, absolute, api } from "@/lib/api";
import { bytes, timeOfDay } from "@/lib/format";
import { useObjectUrl } from "@/lib/hooks";
import { deleteCapture, listCaptures, type Capture } from "@/lib/media-store";
import { pipelineOptions, useSettings } from "@/lib/settings";
import type { ImageAnalysis } from "@/lib/types";

const EXT = [".jpg", ".jpeg", ".png", ".webp"];

function CaptureThumb({ c, onUse, onDelete }: { c: Capture; onUse: () => void; onDelete: () => void }) {
  const url = useObjectUrl(c.original);
  return (
    <div className="w-40 shrink-0 border border-ink bg-panel">
      <button type="button" onClick={onUse} className="block w-full" aria-label="Analyze this capture">
        {/* eslint-disable-next-line @next/next/no-img-element -- local blob URL */}
        {url && <img src={url} alt="Camera capture" className="aspect-video w-full object-cover" />}
      </button>
      <div className="flex items-center justify-between border-t border-ink px-2 py-1">
        <span className="label text-[10px] text-muted">
          {timeOfDay(c.createdAt / 1000)} {c.enhanced ? "· +enh" : ""}
        </span>
        <button type="button" onClick={onDelete} aria-label="Delete capture" className="text-muted hover:text-danger">
          <Trash2 className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

export function ImagePage() {
  const settings = useSettings();
  const [file, setFile] = useState<File | null>(null);
  const preview = useObjectUrl(file);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<ImageAnalysis | null>(null);
  const [overlays, setOverlays] = useState<OverlayToggles>(ALL_OVERLAYS);
  const [captures, setCaptures] = useState<Capture[]>([]);

  useEffect(() => {
    listCaptures().then(setCaptures).catch(() => setCaptures([]));
  }, []);

  const choose = (f: File) => {
    setFile(f);
    setAnalysis(null);
    setError(null);
  };

  const analyze = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.append("file", file);
    form.append("options", JSON.stringify(pipelineOptions(settings)));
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
  const dl = (path: string) => `${absolute(path)}?download=1`;

  return (
    <div className="space-y-6">
      <PageHeader index="03" title="Image analysis">
        Upload a road image. The server validates it, removes haze, detects lanes and objects, and returns both versions at identical
        dimensions for comparison.
      </PageHeader>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-4">
          <Panel title="input.img" meta={file ? bytes(file.size) : "empty"}>
            {!file ? (
              <Dropzone accept="image/jpeg,image/png,image/webp" extensions={EXT} maxMb={20} onFiles={([f]) => choose(f)}>
                Drop a JPG, PNG or WEBP image
              </Dropzone>
            ) : (
              <div className="flex flex-wrap items-start gap-4">
                {/* eslint-disable-next-line @next/next/no-img-element -- local preview */}
                {preview && <img src={preview} alt="Selected image preview" className="max-h-56 max-w-full border border-ink object-contain" />}
                <div className="min-w-0 flex-1 space-y-3">
                  <p className="truncate font-mono text-sm">{file.name}</p>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="primary" loading={busy} onClick={analyze}>
                      {busy ? "Processing" : "Analyze image"}
                    </Button>
                    <Button icon={<X className="size-4" />} disabled={busy} onClick={() => { setFile(null); setAnalysis(null); }}>
                      Remove
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </Panel>

          {captures.length > 0 && (
            <Panel title="camera_captures" meta={`${captures.length} stored in this browser`} tone="plain">
              <div className="flex gap-3 overflow-x-auto pb-1">
                {captures.map((c) => (
                  <CaptureThumb
                    key={c.id}
                    c={c}
                    onUse={() => choose(new File([c.original], `capture-${c.id}.jpg`, { type: "image/jpeg" }))}
                    onDelete={async () => {
                      await deleteCapture(c.id);
                      setCaptures((cs) => cs.filter((x) => x.id !== c.id));
                    }}
                  />
                ))}
              </div>
            </Panel>
          )}

          {error && <Notice tone="danger" title="Analysis failed">{error}</Notice>}

          {analysis && r ? (
            <>
              <CompareSlider
                before={absolute(analysis.files.original)}
                after={absolute(analysis.files.enhanced)}
                width={r.width}
                height={r.height}
                overlay={<OverlaySvg result={r} show={overlays} />}
              />
              <div className="flex flex-wrap items-center gap-x-6 border border-ink bg-panel px-3">
                <Toggle label="Lanes" checked={overlays.lanes} onChange={(v) => setOverlays((o) => ({ ...o, lanes: v }))} />
                <Toggle label="Objects" checked={overlays.objects} onChange={(v) => setOverlays((o) => ({ ...o, objects: v }))} />
                <Toggle label="Smog" checked={overlays.smog} onChange={(v) => setOverlays((o) => ({ ...o, smog: v }))} />
              </div>
              <Panel title="downloads" meta={`expires ${timeOfDay(analysis.expires_at)}`} tone="lime">
                <div className="flex flex-wrap gap-2">
                  {[
                    ["Enhanced PNG", analysis.files.enhanced_png],
                    ["Enhanced JPG", analysis.files.enhanced],
                    ["Annotated JPG", analysis.files.annotated],
                    ["Result JSON", analysis.files.result],
                  ].map(([label, path]) => (
                    <a key={label} href={dl(path)} className="label inline-flex h-9 items-center gap-2 border border-ink bg-panel px-3 brut-shadow brut-press">
                      <Download className="size-4" /> {label}
                    </a>
                  ))}
                </div>
                <p className="mt-3 text-xs text-ink-2">
                  Results are stored temporarily on the server and deleted automatically. Fog removal can introduce artifacts and cannot reveal
                  objects the camera did not capture.
                </p>
              </Panel>
              <div className="grid gap-4 md:grid-cols-2">
                <VisibilityPanel v={r.visibility} />
                <LanesPanel lanes={r.lanes} />
                <ObjectsPanel result={r} />
                <TimingsPanel result={r} extra={[["Resolution", `${r.width}×${r.height}`], ["Dehaze strength", r.dehaze ? r.dehaze.strength.toFixed(2) : "off"]]} />
              </div>
            </>
          ) : (
            !busy && <Empty>Results appear here after analysis</Empty>
          )}
        </div>
        <div className="space-y-4">
          <OptionsPanel />
        </div>
      </div>
    </div>
  );
}
