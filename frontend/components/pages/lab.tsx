"use client";

import { useEffect, useState } from "react";
import { Download, FlaskConical, Play, Printer, Trash2, Upload } from "lucide-react";
import { useStatus } from "@/components/shell/status-context";
import { Badge, Button, Empty, KeyValue, Notice, PageHeader, Panel, cx } from "@/components/ui";
import { Dropzone } from "@/components/vision/dropzone";
import { ApiError, api, blobUrl, downloadProtected } from "@/lib/api";
import { FOG_ORDER, duration, num, pct, timeOfDay } from "@/lib/format";
import { usePoll } from "@/lib/hooks";
import { pipelineOptions, updateSettings, useSettings } from "@/lib/settings";
import type { JobSnapshot } from "@/lib/types";

interface Item {
  id: string;
  filename: string;
  kind: "image" | "video";
  categories: string[];
  ground_truth: { reference: boolean; lane_mask: boolean; labels: boolean };
}
interface RunRow {
  id: string;
  label: string;
  created_at: number;
  status: string;
  version: { hash?: string };
  headline: { total: number; succeeded: number; failed: number; mean_ms: number | null } | null;
}
interface Dataset {
  id: string;
  name: string;
  created_at: number;
  item_count?: number;
  run_count?: number;
  items?: Item[];
  runs?: RunRow[];
}
interface Summary {
  total: number;
  succeeded: number;
  failed: number;
  elapsed_s: number;
  throughput_items_per_s: number | null;
  latency_ms: Record<string, { mean: number; p95: number; n: number }>;
  bottleneck: { stage: string | null; share: number | null };
  dehaze: { n: number; psnr_in: number | null; psnr_out: number | null; psnr_gain: number | null; ssim_in: number | null; ssim_out: number | null; ssim_gain: number | null } | null;
  lanes: { n: number; precision: number | null; recall: number | null; f1: number | null; iou: number | null; false_positives: number; false_negatives: number; true_positives: number } | null;
  objects: { n_images: number; precision: number | null; recall: number | null; map50: number | null; ap50_per_class: Record<string, number | null> } | null;
  fog_classification: { n: number; accuracy: number; confusion: Record<string, Record<string, number>> } | null;
  lpips: { available: boolean; reason: string };
  by_category: Record<string, { n: number; mean_ms: number | null; psnr_gain: number | null; lane_f1: number | null; fog_accuracy: number | null }>;
  system: { cpu_percent_mean: number | null; cpu_percent_max: number | null; process_rss_mb_max: number | null; gpu: unknown; gpu_note: string | null };
  errors: { item: string; error: string }[];
  recommendations: string[];
}
interface RunDetail {
  id: string;
  dataset_id: string;
  label: string;
  status: string;
  created_at: number;
  version: { hash?: string; detector?: string };
  summary: Summary | null;
  progress: JobSnapshot | null;
  results: ({ item_id: string; status: string; error: string | null; filename: string; kind: string; categories: string[]; fog_label?: string; fog_predicted?: string; timings_ms?: Record<string, number>; lane_metrics?: { f1: number | null }; dehaze?: { psnr_in: number | null; psnr_out: number | null } })[];
}
interface Compare {
  same_dataset: boolean;
  base: { label: string; version: { hash?: string } };
  target: { label: string; version: { hash?: string } };
  rows: { metric: string; base: number; target: number; delta: number; better: string; verdict: string }[];
  regressions: number;
  improvements: number;
}

const GT_KINDS = [
  { value: "reference", label: "Clear reference (PSNR/SSIM)", accept: "image/*" },
  { value: "lane_mask", label: "Lane mask (P/R/F1/IoU)", accept: "image/*" },
  { value: "labels", label: "YOLO labels .txt (mAP)", accept: ".txt,text/plain" },
];

function TokenGate({ error }: { error?: string | null }) {
  const [value, setValue] = useState("");
  return (
    <Panel title="access.lock" tone="ink" className="max-w-lg">
      <p className="text-sm">Vision Lab is protected. Enter the server&apos;s ADMIN_TOKEN. It is kept only in this browser.</p>
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
      <form
        className="mt-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          updateSettings((s) => ({ ...s, adminToken: value.trim() }));
        }}
      >
        <input type="password" aria-label="Admin token" value={value} onChange={(e) => setValue(e.target.value)} className="h-10 min-w-0 flex-1 border border-ink bg-panel px-3 font-mono text-sm" autoComplete="off" />
        <Button variant="primary" type="submit">Unlock</Button>
      </form>
    </Panel>
  );
}

function Thumb({ runId, itemId, token }: { runId: string; itemId: string; token: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let u: string | null = null;
    blobUrl(`/api/lab/runs/${runId}/files/${itemId}_annotated.jpg`, token).then((x) => setUrl((u = x))).catch(() => undefined);
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [runId, itemId, token]);
  // eslint-disable-next-line @next/next/no-img-element -- protected blob
  return url ? <img src={url} alt="" className="h-12 w-20 border border-ink object-cover" /> : <div className="h-12 w-20 border border-ink bg-hair" />;
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="border border-ink bg-panel p-3">
      <div className="label text-muted">{label}</div>
      <div className="mt-1 font-mono text-lg font-semibold tabular">{value}</div>
      {hint && <div className="text-[11px] text-muted">{hint}</div>}
    </div>
  );
}

function RunReport({ runId, token }: { runId: string; token: string }) {
  const { data: run, error } = usePoll<RunDetail>(`/api/lab/runs/${runId}`, 1000, token, (r) =>
    ["completed", "failed", "cancelled"].includes(r.status),
  );
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!run) return <Empty>Loading run…</Empty>;
  const s = run.summary;
  const prog = run.progress;
  return (
    <div className="space-y-4" id="lab-report">
      <Panel title={`run_${run.id.slice(0, 8)}.report`} meta={`${run.status.toUpperCase()} · pipeline ${run.version.hash ?? "?"}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-mono text-lg font-bold">{run.label || "unlabelled run"}</div>
            <div className="label text-muted">started {timeOfDay(run.created_at)}</div>
          </div>
          <div className="flex flex-wrap gap-2 no-print">
            <Button size="sm" icon={<Download className="size-4" />} disabled={!s} onClick={() => downloadProtected(`/api/lab/runs/${run.id}/report.json`, `vision-lab-${run.id.slice(0, 8)}.json`, token)}>JSON</Button>
            <Button size="sm" icon={<Download className="size-4" />} disabled={!s} onClick={() => downloadProtected(`/api/lab/runs/${run.id}/report.csv`, `vision-lab-${run.id.slice(0, 8)}.csv`, token)}>CSV</Button>
            <Button size="sm" icon={<Printer className="size-4" />} disabled={!s} onClick={() => window.print()}>PDF (print)</Button>
            {!s && run.status !== "failed" && (
              <Button size="sm" variant="danger" onClick={() => api(`/api/lab/runs/${run.id}`, { method: "DELETE", adminToken: token })}>Cancel</Button>
            )}
          </div>
        </div>
        {prog && !s && (
          <p className="label mt-3 tabular text-muted">
            {prog.processed_frames}/{prog.total_frames ?? "?"} items · {duration(prog.elapsed_s)}
          </p>
        )}
      </Panel>

      {s && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
            <Metric label="Files" value={String(s.total)} hint={`${s.succeeded} ok · ${s.failed} failed`} />
            <Metric label="Mean latency" value={s.latency_ms.total ? `${s.latency_ms.total.mean.toFixed(0)} ms` : "—"} hint={s.latency_ms.total ? `p95 ${s.latency_ms.total.p95.toFixed(0)} ms` : undefined} />
            <Metric label="Throughput" value={s.throughput_items_per_s ? `${s.throughput_items_per_s.toFixed(2)}/s` : "—"} hint={`${duration(s.elapsed_s)} total`} />
            <Metric label="Bottleneck" value={s.bottleneck.stage ?? "—"} hint={s.bottleneck.share ? `${pct(s.bottleneck.share)} of time` : undefined} />
            <Metric label="CPU mean / max" value={s.system.cpu_percent_mean != null ? `${s.system.cpu_percent_mean.toFixed(0)}% / ${s.system.cpu_percent_max?.toFixed(0)}%` : "—"} />
            <Metric label="Peak RAM (API)" value={s.system.process_rss_mb_max ? `${s.system.process_rss_mb_max.toFixed(0)} MB` : "—"} hint={s.system.gpu_note ?? undefined} />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="fog_removal.metrics" meta={s.dehaze ? `n=${s.dehaze.n}` : "no references"} tone="plain">
              {!s.dehaze ? (
                <Empty>Attach clear reference images to measure PSNR/SSIM</Empty>
              ) : (
                <KeyValue
                  rows={[
                    ["PSNR input → output", `${num(s.dehaze.psnr_in, 2)} → ${num(s.dehaze.psnr_out, 2)} dB`],
                    ["PSNR gain", `${s.dehaze.psnr_gain != null ? (s.dehaze.psnr_gain >= 0 ? "+" : "") + s.dehaze.psnr_gain.toFixed(2) : "—"} dB`],
                    ["SSIM input → output", `${num(s.dehaze.ssim_in, 3)} → ${num(s.dehaze.ssim_out, 3)}`],
                    ["SSIM gain", s.dehaze.ssim_gain != null ? s.dehaze.ssim_gain.toFixed(3) : "—"],
                    ["LPIPS", s.lpips.available ? "measured" : `not measured — ${s.lpips.reason}`],
                    ["Dehaze latency", s.latency_ms.dehaze ? `${s.latency_ms.dehaze.mean.toFixed(1)} ms (≈${(1000 / s.latency_ms.dehaze.mean).toFixed(0)} FPS)` : "—"],
                  ]}
                />
              )}
            </Panel>
            <Panel title="lanes.metrics" meta={s.lanes ? `n=${s.lanes.n}` : "no masks"} tone="plain">
              {!s.lanes ? (
                <Empty>Attach lane masks to measure precision/recall</Empty>
              ) : (
                <KeyValue
                  rows={[
                    ["Precision", num(s.lanes.precision, 3)],
                    ["Recall", num(s.lanes.recall, 3)],
                    ["F1", num(s.lanes.f1, 3)],
                    ["IoU", num(s.lanes.iou, 3)],
                    ["Lanes TP / FP / FN", `${s.lanes.true_positives} / ${s.lanes.false_positives} / ${s.lanes.false_negatives}`],
                  ]}
                />
              )}
            </Panel>
            <Panel title="objects.metrics" meta={s.objects ? `n=${s.objects.n_images}` : "no labels"} tone="plain">
              {!s.objects ? (
                <Empty>Attach YOLO labels to measure precision/recall/mAP</Empty>
              ) : (
                <KeyValue
                  rows={[
                    ["Precision", num(s.objects.precision, 3)],
                    ["Recall", num(s.objects.recall, 3)],
                    ["mAP@0.5", num(s.objects.map50, 3)],
                    ...Object.entries(s.objects.ap50_per_class).map(([k, v]) => [`AP50 ${k}`, num(v, 3)] as [string, string]),
                  ]}
                />
              )}
            </Panel>
            <Panel title="fog_classifier.metrics" meta={s.fog_classification ? `n=${s.fog_classification.n}` : "no fog labels"} tone="plain">
              {!s.fog_classification ? (
                <Empty>Tag items with a fog category to measure accuracy</Empty>
              ) : (
                <div>
                  <div className="mb-3 font-mono text-lg font-semibold">Accuracy {pct(s.fog_classification.accuracy, 1)}</div>
                  <div className="overflow-x-auto">
                    <table className="w-full border border-ink text-center font-mono text-xs">
                      <thead>
                        <tr className="bg-ink text-white">
                          <th className="p-1 text-left">true ↓ / pred →</th>
                          {FOG_ORDER.map((c) => <th key={c} className="p-1">{c.replace("_", " ")}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {FOG_ORDER.map((t) => (
                          <tr key={t} className="border-t border-ink/20">
                            <td className="p-1 text-left">{t.replace("_", " ")}</td>
                            {FOG_ORDER.map((p) => {
                              const n = s.fog_classification!.confusion[t]?.[p] ?? 0;
                              return <td key={p} className={cx("p-1 tabular", n > 0 && t === p && "bg-lime", n > 0 && t !== p && "bg-danger/15")}>{n || ""}</td>;
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </Panel>
          </div>

          <Panel title="by_category" tone="plain">
            <div className="overflow-x-auto">
              <table className="w-full font-mono text-xs">
                <thead>
                  <tr className="border-b border-ink text-left">
                    {["Category", "n", "Mean ms", "PSNR gain", "Lane F1", "Fog acc."].map((h) => <th key={h} className="label py-1.5 pr-3">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(s.by_category).map(([k, v]) => (
                    <tr key={k} className="border-b border-hair">
                      <td className="py-1.5 pr-3">{k}</td>
                      <td className="pr-3 tabular">{v.n}</td>
                      <td className="pr-3 tabular">{num(v.mean_ms, 0)}</td>
                      <td className="pr-3 tabular">{v.psnr_gain == null ? "—" : `${v.psnr_gain >= 0 ? "+" : ""}${v.psnr_gain.toFixed(2)} dB`}</td>
                      <td className="pr-3 tabular">{num(v.lane_f1, 2)}</td>
                      <td className="pr-3 tabular">{v.fog_accuracy == null ? "—" : pct(v.fog_accuracy)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title="recommendations.txt" tone="lime">
              <ul className="list-inside list-disc space-y-1.5 text-sm">
                {s.recommendations.map((r) => <li key={r}>{r}</li>)}
              </ul>
            </Panel>
            <Panel title="errors.log" meta={String(s.errors.length)} tone={s.errors.length ? "ink" : "plain"}>
              {s.errors.length === 0 ? <Empty>No errors</Empty> : (
                <ul className="space-y-1.5 font-mono text-xs">
                  {s.errors.map((e, i) => <li key={i}><span className="font-semibold">{e.item}</span>: {e.error}</li>)}
                </ul>
              )}
            </Panel>
          </div>

          <Panel title="results.csv" meta={`${run.results.length} rows`} tone="plain">
            <div className="max-h-[480px] overflow-auto">
              <table className="w-full font-mono text-xs">
                <thead className="sticky top-0 bg-panel">
                  <tr className="border-b border-ink text-left">
                    {["", "File", "Status", "Fog label → pred.", "Total ms", "Lane F1", "PSNR in → out"].map((h) => <th key={h} className="label py-1.5 pr-3">{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {run.results.map((r) => (
                    <tr key={r.item_id} className="border-b border-hair">
                      <td className="py-1 pr-2">{r.kind === "image" && r.status === "ok" ? <Thumb runId={run.id} itemId={r.item_id} token={token} /> : null}</td>
                      <td className="max-w-56 truncate pr-3" title={r.filename}>{r.filename}</td>
                      <td className={cx("pr-3", r.status !== "ok" && "text-danger")} title={r.error ?? undefined}>{r.status}</td>
                      <td className="pr-3">
                        {r.fog_label ? `${r.fog_label} → ` : ""}
                        <span className={r.fog_label && r.fog_label !== r.fog_predicted ? "text-danger" : undefined}>{r.fog_predicted ?? "—"}</span>
                      </td>
                      <td className="pr-3 tabular">{num(r.timings_ms?.total, 0)}</td>
                      <td className="pr-3 tabular">{num(r.lane_metrics?.f1, 2)}</td>
                      <td className="pr-3 tabular">{r.dehaze ? `${num(r.dehaze.psnr_in, 1)} → ${num(r.dehaze.psnr_out, 1)}` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}
    </div>
  );
}

function ComparePanel({ runs, token }: { runs: RunRow[]; token: string }) {
  const done = runs.filter((r) => r.status === "completed");
  const [base, setBase] = useState("");
  const [target, setTarget] = useState("");
  const [cmp, setCmp] = useState<Compare | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (done.length < 2) return <Empty>Complete two runs to compare versions</Empty>;
  const opt = (r: RunRow) => `${r.label || r.id.slice(0, 8)} · ${r.version.hash ?? ""} · ${timeOfDay(r.created_at)}`;
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
        {[["Baseline", base, setBase], ["Candidate", target, setTarget]].map(([label, val, set]) => (
          <select key={label as string} aria-label={label as string} value={val as string} onChange={(e) => (set as (v: string) => void)(e.target.value)} className="h-10 border border-ink bg-panel px-2 font-mono text-xs">
            <option value="">{label as string}…</option>
            {done.map((r) => <option key={r.id} value={r.id}>{opt(r)}</option>)}
          </select>
        ))}
        <Button
          variant="primary"
          disabled={!base || !target || base === target}
          onClick={async () => {
            setError(null);
            try {
              setCmp(await api<Compare>(`/api/lab/compare?base=${base}&target=${target}`, { adminToken: token }));
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
            }
          }}
        >
          Compare
        </Button>
      </div>
      {error && <Notice tone="danger">{error}</Notice>}
      {cmp && (
        <div>
          {!cmp.same_dataset && <Notice tone="warn">These runs used different datasets; differences may not be regressions.</Notice>}
          <p className="label my-2">
            <span className="text-danger">{cmp.regressions} regression(s)</span> · <span className="text-ok">{cmp.improvements} improvement(s)</span>
          </p>
          <table className="w-full font-mono text-xs">
            <thead>
              <tr className="border-b border-ink text-left">
                {["Metric", "Baseline", "Candidate", "Δ", "Verdict"].map((h) => <th key={h} className="label py-1.5 pr-3">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {cmp.rows.map((r) => (
                <tr key={r.metric} className="border-b border-hair">
                  <td className="py-1.5 pr-3">{r.metric}</td>
                  <td className="pr-3 tabular">{r.base}</td>
                  <td className="pr-3 tabular">{r.target}</td>
                  <td className="pr-3 tabular">{r.delta > 0 ? "+" : ""}{r.delta}</td>
                  <td className="pr-3">
                    <Badge color={r.verdict === "regressed" ? "var(--danger)" : r.verdict === "improved" ? "var(--ok)" : "var(--panel)"} text={r.verdict === "unchanged" ? "var(--ink)" : "#fff"}>{r.verdict}</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function LabPage() {
  const settings = useSettings();
  const { system } = useStatus();
  const token = settings.adminToken;
  const [refresh, setRefresh] = useState(0);
  const datasets = usePoll<Dataset[]>(`/api/lab/datasets?r=${refresh}`, 0, token);
  const [selected, setSelected] = useState<string | null>(null);
  const detail = usePoll<Dataset>(selected ? `/api/lab/datasets/${selected}?r=${refresh}` : null, 3000, token);
  const [categories, setCategories] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [files, setFiles] = useState<File[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);
  const [runLabel, setRunLabel] = useState("");
  const [activeRun, setActiveRun] = useState<string | null>(null);
  const [gt, setGt] = useState<{ item: string; kind: string } | null>(null);

  useEffect(() => {
    api<{ categories: string[] }>("/api/lab/categories", { adminToken: token }).then((r) => setCategories(r.categories)).catch(() => undefined);
  }, [token]);

  const locked = datasets.error?.includes("401") || datasets.error?.toLowerCase().includes("admin-token") || (system?.vision_lab_protected && !token);
  const bump = () => setRefresh((r) => r + 1);
  const act = async (label: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(label);
    setMsg(null);
    try {
      await fn();
      if (ok) setMsg({ tone: "ok", text: ok });
      bump();
    } catch (e) {
      setMsg({ tone: "danger", text: e instanceof ApiError ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };

  if (locked) {
    return (
      <div className="space-y-6">
        <PageHeader index="07" title="Vision Lab">Automated testing for developers.</PageHeader>
        <TokenGate error={token ? "That token was rejected." : null} />
      </div>
    );
  }

  const ds = detail.data;
  return (
    <div className="space-y-6">
      <PageHeader index="07" title="Vision Lab">
        Build test datasets, attach ground truth, run the full pipeline over every file and compare model versions. Only measured metrics are
        reported; metrics without ground truth are left out.
      </PageHeader>
      {system && !system.vision_lab_protected && (
        <Notice tone="warn" title="Development mode">ADMIN_TOKEN is not set on the server, so Vision Lab is open. Set it before deploying.</Notice>
      )}
      {datasets.error && !locked && <Notice tone="danger">{datasets.error}</Notice>}
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      <div className="grid gap-4 xl:grid-cols-[300px_minmax(0,1fr)]">
        <div className="space-y-4">
          <Panel title="datasets" meta={String(datasets.data?.length ?? 0)}>
            <form
              className="flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return;
                act("create", async () => {
                  const d = await api<Dataset>("/api/lab/datasets", { method: "POST", adminToken: token, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
                  setSelected(d.id);
                  setName("");
                });
              }}
            >
              <input aria-label="New dataset name" placeholder="New dataset name" value={name} onChange={(e) => setName(e.target.value)} className="h-9 min-w-0 flex-1 border border-ink bg-panel px-2 font-mono text-xs" />
              <Button size="sm" variant="primary" type="submit" loading={busy === "create"}>Add</Button>
            </form>
            <ul className="mt-3 divide-y divide-hair">
              {(datasets.data ?? []).map((d) => (
                <li key={d.id}>
                  <button type="button" onClick={() => { setSelected(d.id); setActiveRun(null); }} className={cx("flex w-full items-center justify-between gap-2 px-1 py-2 text-left", selected === d.id && "bg-lime")}>
                    <span className="truncate font-mono text-sm">{d.name}</span>
                    <span className="label shrink-0 text-muted">{d.item_count} files · {d.run_count} runs</span>
                  </button>
                </li>
              ))}
              {datasets.data?.length === 0 && <li className="py-3 text-xs text-muted">No datasets yet.</li>}
            </ul>
          </Panel>
          <Notice title="Ground truth formats">
            Reference: the same scene without fog. Lane mask: white lane boundaries on black. Labels: YOLO txt with COCO class ids
            (<code className="font-mono">class cx cy w h</code>, normalised).
          </Notice>
        </div>

        <div className="min-w-0 space-y-4">
          {!ds ? (
            <Empty>Select or create a dataset</Empty>
          ) : (
            <>
              <Panel title={ds.name} meta={`${ds.items?.length ?? 0} files`}>
                <div className="grid gap-4 lg:grid-cols-2">
                  <div className="space-y-3">
                    <Dropzone accept="image/*,video/*" extensions={[".jpg", ".jpeg", ".png", ".webp", ".mp4", ".mov", ".webm", ".avi"]} maxMb={200} multiple onFiles={setFiles}>
                      {files.length ? `${files.length} file(s) selected` : "Drop images or videos"}
                    </Dropzone>
                    <div>
                      <div className="label mb-1.5 text-muted">Categories for these files</div>
                      <div className="flex flex-wrap gap-1.5">
                        {categories.map((c) => {
                          const on = chosen.includes(c);
                          return (
                            <button key={c} type="button" aria-pressed={on} onClick={() => setChosen((cs) => (on ? cs.filter((x) => x !== c) : [...cs, c]))} className={cx("label border border-ink px-2 py-1", on ? "bg-ink text-white" : "bg-panel hover:bg-lime")}>
                              {c.replace(/_/g, " ")}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <Button
                      variant="primary"
                      icon={<Upload className="size-4" />}
                      disabled={!files.length}
                      loading={busy === "upload"}
                      onClick={() =>
                        act("upload", async () => {
                          const form = new FormData();
                          files.forEach((f) => form.append("files", f));
                          form.append("categories", chosen.join(","));
                          const res = await api<{ added: unknown[]; errors: { filename: string; error: string }[] }>(`/api/lab/datasets/${ds.id}/items`, { method: "POST", body: form, adminToken: token });
                          setFiles([]);
                          if (res.errors.length) throw new Error(res.errors.map((e) => `${e.filename}: ${e.error}`).join("; "));
                        }, "Files added")
                      }
                    >
                      Upload to dataset
                    </Button>
                  </div>
                  <div className="space-y-3 border border-ink p-3">
                    <div className="label">Synthetic benchmark</div>
                    <p className="text-xs text-ink-2">
                      Procedural roads × 5 fog levels (Koschmieder model, 800/250/90/35 m visibility). Each comes with a clear reference, a lane mask and a
                      fog label, so PSNR/SSIM, lane metrics and classifier accuracy can all be measured.
                    </p>
                    <SyntheticForm busy={busy === "synthetic"} onRun={(scenes, seed) => act("synthetic", () => {
                      const form = new FormData();
                      form.append("scenes", String(scenes));
                      form.append("seed", String(seed));
                      return api(`/api/lab/datasets/${ds.id}/synthetic`, { method: "POST", body: form, adminToken: token });
                    }, "Synthetic set generated")} />
                    <div className="border-t border-ink pt-3">
                      <div className="label mb-1.5">Run tests with current settings</div>
                      <div className="flex gap-2">
                        <input aria-label="Run label" placeholder="label, e.g. baseline" value={runLabel} onChange={(e) => setRunLabel(e.target.value)} className="h-10 min-w-0 flex-1 border border-ink bg-panel px-2 font-mono text-xs" />
                        <Button
                          variant="lime"
                          icon={<Play className="size-4" />}
                          disabled={!ds.items?.length}
                          loading={busy === "run"}
                          onClick={() => act("run", async () => {
                            const form = new FormData();
                            form.append("label", runLabel);
                            form.append("options", JSON.stringify(pipelineOptions(settings, { smog: false })));
                            const r = await api<{ run_id: string }>(`/api/lab/datasets/${ds.id}/runs`, { method: "POST", body: form, adminToken: token });
                            setActiveRun(r.run_id);
                            setRunLabel("");
                          })}
                        >
                          Run
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
                <div className="mt-4 flex justify-end">
                  <Button size="sm" variant="danger" icon={<Trash2 className="size-4" />} onClick={() => confirm(`Delete dataset "${ds.name}" and all its runs?`) && act("delete", async () => {
                    await api(`/api/lab/datasets/${ds.id}`, { method: "DELETE", adminToken: token });
                    setSelected(null);
                  })}>
                    Delete dataset
                  </Button>
                </div>
              </Panel>

              <Panel title="items" meta={`${ds.items?.length ?? 0}`} tone="plain">
                {!ds.items?.length ? (
                  <Empty>No files yet</Empty>
                ) : (
                  <div className="max-h-[360px] overflow-auto">
                    <table className="w-full font-mono text-xs">
                      <thead className="sticky top-0 bg-panel">
                        <tr className="border-b border-ink text-left">
                          {["File", "Kind", "Categories", "Ground truth", ""].map((h) => <th key={h} className="label py-1.5 pr-3">{h}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {ds.items.map((it) => (
                          <tr key={it.id} className="border-b border-hair align-top">
                            <td className="max-w-56 truncate py-1.5 pr-3" title={it.filename}>{it.filename}</td>
                            <td className="pr-3">{it.kind}</td>
                            <td className="pr-3">{it.categories.join(", ") || "—"}</td>
                            <td className="pr-3">
                              {(["reference", "lane_mask", "labels"] as const).map((k) => (
                                <span key={k} className={cx("mr-1 inline-block border px-1", it.ground_truth[k] ? "border-ink bg-lime" : "border-hair text-muted")}>{k === "lane_mask" ? "lanes" : k === "reference" ? "ref" : "labels"}</span>
                              ))}
                              {it.kind === "image" && (
                                <GroundTruthUpload
                                  open={gt?.item === it.id}
                                  kind={gt?.item === it.id ? gt.kind : "reference"}
                                  onOpen={() => setGt({ item: it.id, kind: "reference" })}
                                  onKind={(k) => setGt({ item: it.id, kind: k })}
                                  onFile={(f) => act("gt", () => {
                                    const form = new FormData();
                                    form.append("kind", gt!.kind);
                                    form.append("file", f);
                                    return api(`/api/lab/items/${it.id}/ground-truth`, { method: "POST", body: form, adminToken: token }).then(() => setGt(null));
                                  }, "Ground truth attached")}
                                />
                              )}
                            </td>
                            <td>
                              <button type="button" aria-label={`Delete ${it.filename}`} className="text-muted hover:text-danger" onClick={() => act("del", () => api(`/api/lab/items/${it.id}`, { method: "DELETE", adminToken: token }))}>
                                <Trash2 className="size-4" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>

              <Panel title="runs" meta={`${ds.runs?.length ?? 0}`} tone="plain">
                {!ds.runs?.length ? (
                  <Empty>No runs yet</Empty>
                ) : (
                  <ul className="divide-y divide-hair">
                    {ds.runs.map((r) => (
                      <li key={r.id}>
                        <button type="button" onClick={() => setActiveRun(r.id)} className={cx("flex w-full flex-wrap items-center gap-3 px-1 py-2 text-left", activeRun === r.id && "bg-lime")}>
                          <FlaskConical className="size-4" aria-hidden />
                          <span className="font-mono text-sm">{r.label || r.id.slice(0, 8)}</span>
                          <span className="label text-muted">{r.version.hash}</span>
                          <Badge color={r.status === "completed" ? "var(--ok)" : r.status === "failed" ? "var(--danger)" : "var(--warn)"} text={r.status === "processing" || r.status === "queued" ? "var(--ink)" : "#fff"}>{r.status}</Badge>
                          {r.headline && <span className="label ml-auto tabular text-muted">{r.headline.succeeded}/{r.headline.total} ok · {num(r.headline.mean_ms, 0)} ms</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>

              <Panel title="regression_compare" tone="ink">
                <ComparePanel runs={ds.runs ?? []} token={token} />
              </Panel>

              {activeRun && <RunReport key={activeRun} runId={activeRun} token={token} />}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function SyntheticForm({ busy, onRun }: { busy: boolean; onRun: (scenes: number, seed: number) => void }) {
  const [scenes, setScenes] = useState(4);
  const [seed, setSeed] = useState(42);
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="label">
        Scenes
        <input type="number" min={1} max={20} value={scenes} onChange={(e) => setScenes(Number(e.target.value))} className="mt-1 block h-9 w-20 border border-ink bg-panel px-2 font-mono text-xs" />
      </label>
      <label className="label">
        Seed
        <input type="number" value={seed} onChange={(e) => setSeed(Number(e.target.value))} className="mt-1 block h-9 w-24 border border-ink bg-panel px-2 font-mono text-xs" />
      </label>
      <Button size="sm" loading={busy} onClick={() => onRun(scenes, seed)}>Generate {scenes * 5} images</Button>
    </div>
  );
}

function GroundTruthUpload({ open, kind, onOpen, onKind, onFile }: { open: boolean; kind: string; onOpen: () => void; onKind: (k: string) => void; onFile: (f: File) => void }) {
  if (!open) {
    return (
      <button type="button" onClick={onOpen} className="label ml-1 underline">
        attach
      </button>
    );
  }
  const accept = GT_KINDS.find((g) => g.value === kind)?.accept;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      <select aria-label="Ground truth type" value={kind} onChange={(e) => onKind(e.target.value)} className="h-7 border border-ink bg-panel px-1 text-[11px]">
        {GT_KINDS.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}
      </select>
      <input type="file" aria-label="Ground truth file" accept={accept} onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])} className="max-w-48 text-[11px]" />
    </div>
  );
}
