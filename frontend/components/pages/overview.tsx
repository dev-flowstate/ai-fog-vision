"use client";

import Link from "next/link";
import { ArrowUpRight, Camera, Film, Image as ImageIcon } from "lucide-react";
import DecryptedText from "@/components/reactbits/DecryptedText";
import CountUp from "@/components/reactbits/CountUp";
import { useStatus } from "@/components/shell/status-context";
import { Badge, Empty, FogBadge, KeyValue, LinkButton, Notice, Panel, SectionLabel, cx } from "@/components/ui";
import { CompareSlider } from "@/components/vision/compare-slider";
import { OverlaySvg } from "@/components/vision/overlay";
import { FOG_META, FOG_ORDER, LANE_STATUS_META, SAFETY_NOTICE, duration, ms, timeOfDay } from "@/lib/format";
import { usePoll } from "@/lib/hooks";
import type { AnalysisResult, HistoryItem } from "@/lib/types";
import demo from "@/public/demo/result.json";

const demoResult = demo as unknown as AnalysisResult;

const INPUTS = [
  { href: "/live", icon: Camera, title: "Live camera", text: "Webcam, USB or phone camera streamed to the inference server over WebSocket." },
  { href: "/image", icon: ImageIcon, title: "Image upload", text: "JPG, PNG or WEBP. Slider comparison with synchronised zoom and downloads." },
  { href: "/video", icon: Film, title: "Video upload", text: "MP4, MOV, WEBM or AVI. FFmpeg frame pipeline with audio preserved." },
];

export function OverviewPage() {
  const { system, models, online, error } = useStatus();
  const stats = usePoll<{ total: number; by_source: Record<string, number>; by_fog: Record<string, number> }>("/api/history/stats", 15000);
  const recent = usePoll<{ items: HistoryItem[] }>("/api/history?limit=6", 15000);
  const fogTotal = Object.values(stats.data?.by_fog ?? {}).reduce((a, b) => a + b, 0);

  return (
    <div className="space-y-6">
      {/* Hero */}
      <section className="grid gap-px border border-ink bg-ink xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div className="flex flex-col justify-between gap-8 bg-panel p-6 sm:p-8">
          <div>
            <span className="label inline-block bg-blue px-2 py-1 text-white">Visibility assistant</span>
            <h1 className="mt-5 font-mono text-5xl font-bold uppercase leading-[0.95] tracking-tight sm:text-6xl">
              <DecryptedText text="FOG VISION" animateOn="view" sequential speed={45} revealDirection="start" characters="▓▒░#/\\_=+" encryptedClassName="text-blue" />
              <span className="text-blue">_</span>
            </h1>
            <p className="mt-5 max-w-md font-mono text-lg font-semibold uppercase leading-snug">
              See the road through fog. <span className="text-blue">Measure what the camera can — and can&apos;t — see.</span>
            </p>
            <p className="mt-4 max-w-md text-sm text-ink-2">
              Haze removal, lane boundaries with explicit confidence, road-object detection and a fog-severity index —
              running on real inference, on whatever hardware the server has.
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <LinkButton href="/live" variant="primary">Start live camera</LinkButton>
            <LinkButton href="/image">Analyze image</LinkButton>
            <LinkButton href="/video">Analyze video</LinkButton>
          </div>
        </div>
        <div className="bg-panel">
          <CompareSlider
            before="/demo/original.jpg"
            after="/demo/enhanced.jpg"
            width={demoResult.width}
            height={demoResult.height}
            overlay={<OverlaySvg result={demoResult} />}
            beforeLabel="Foggy input"
            afterLabel="Enhanced + lanes"
          />
          <p className="label border-t border-ink px-3 py-2 text-muted">
            Synthetic test scene (simulated 70 m visibility), processed by this system · {demoResult.visibility.label} · lanes{" "}
            {LANE_STATUS_META[demoResult.lanes!.status].label.toLowerCase()}
          </p>
        </div>
      </section>

      {!online && (
        <Notice tone="danger" title="Backend unreachable">
          {error ?? "Waiting for the API."} Start it with <code className="font-mono">uvicorn app.main:create_app --factory</code> in <code className="font-mono">backend/</code>.
        </Notice>
      )}

      {/* Input methods */}
      <section className="space-y-3">
        <SectionLabel index="02">Input methods</SectionLabel>
        <div className="grid gap-4 md:grid-cols-3">
          {INPUTS.map(({ href, icon: Icon, title, text }, i) => (
            <Link key={href} href={href} className="group relative flex flex-col gap-6 border border-ink bg-panel p-5 pb-10 brut-shadow brut-press">
              <span className="label absolute left-0 top-0 border-b border-r border-ink bg-lime px-2 py-1">{String(i + 1).padStart(2, "0")}</span>
              <Icon className="ml-auto size-6" aria-hidden />
              <div>
                <h3 className="font-mono text-xl font-bold uppercase">{title}</h3>
                <p className="mt-2 text-sm text-ink-2">{text}</p>
              </div>
              <ArrowUpRight className="absolute bottom-4 right-4 size-5 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" aria-hidden />
            </Link>
          ))}
        </div>
      </section>

      {/* System + pipeline + stats */}
      <section className="grid gap-4 xl:grid-cols-3">
        <Panel title="system.json" meta={online ? "online" : "offline"}>
          {!system ? (
            <Empty>No status</Empty>
          ) : (
            <KeyValue
              rows={[
                ["Inference device", system.inference.device],
                ["Providers", system.inference.providers.join(", ") || "—"],
                ["NVIDIA GPU", system.hardware?.nvidia_gpus.length ? system.hardware.nvidia_gpus.map((g) => g.name).join(", ") : "none detected"],
                ["CPU / RAM", `${system.runtime.cpu_percent.toFixed(0)}% · ${system.runtime.ram_used_gb}/${system.runtime.ram_total_gb} GB`],
                ["Live sessions", String(system.runtime.live_sessions)],
                ["Frame latency", system.runtime.latency.live_frame?.avg_ms ? `${ms(system.runtime.latency.live_frame.avg_ms)} avg` : "—"],
                ["Uptime", duration(system.runtime.uptime_s)],
              ]}
            />
          )}
        </Panel>

        <Panel title="pipeline.sh" tone="ink" meta={models?.pipeline_version.hash}>
          {!models ? (
            <Empty>Loading model status</Empty>
          ) : (
            <ul className="space-y-2.5 font-mono text-xs">
              {Object.entries(models.components).map(([key, c]) => {
                const on = c.enabled === false ? false : c.loaded;
                return (
                  <li key={key} className="flex items-start gap-2">
                    <span className="text-blue">$</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-semibold">{key}</span>
                        <span className={cx("label shrink-0", on ? "text-ok" : "text-muted")}>● {on ? "ready" : "off"}</span>
                      </div>
                      <div className="truncate text-muted">
                        &gt; {c.name} <span className="text-ink-2">[{c.type}]</span>
                      </div>
                      {!on && c.reason && <div className="text-muted">&gt; {String(c.reason)}</div>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel title="stats.json" tone="lime">
          <div className="grid grid-cols-3 gap-px border border-ink bg-ink">
            {[
              ["Analyses", stats.data?.total ?? 0],
              ["Images", stats.data?.by_source.image ?? 0],
              ["Videos", stats.data?.by_source.video ?? 0],
            ].map(([label, value]) => (
              <div key={label as string} className="bg-panel p-3">
                <div className="font-mono text-3xl font-bold tabular">
                  {/* key remounts the counter when the real value arrives (it only animates once) */}
                  <CountUp key={Number(value)} to={Number(value)} duration={1} />
                </div>
                <div className="label mt-1 text-muted">{label}</div>
              </div>
            ))}
          </div>
          <div className="mt-4">
            <div className="label mb-2 text-muted">Fog conditions analysed</div>
            {fogTotal === 0 ? (
              <p className="text-xs text-muted">No analyses yet.</p>
            ) : (
              <div className="flex h-6 border border-ink">
                {FOG_ORDER.map((c) => {
                  const n = stats.data?.by_fog[c] ?? 0;
                  return n ? <div key={c} title={`${FOG_META[c].label}: ${n}`} style={{ width: `${(n / fogTotal) * 100}%`, background: FOG_META[c].color }} /> : null;
                })}
              </div>
            )}
          </div>
        </Panel>
      </section>

      <section className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title="recent_detections.log" meta={<Link href="/history" className="underline">view all</Link>}>
          {!recent.data?.items.length ? (
            <Empty>Nothing analysed yet — try an image or the live camera</Empty>
          ) : (
            <ul className="divide-y divide-hair">
              {recent.data.items.map((h) => (
                <li key={h.id} className="flex flex-wrap items-center gap-3 py-2">
                  <span className="label w-12 text-muted">{timeOfDay(h.created_at)}</span>
                  <Badge color="var(--panel)" text="var(--ink)">{h.source}</Badge>
                  <span className="min-w-0 flex-1 truncate font-mono text-sm">{h.filename || "—"}</span>
                  <FogBadge category={h.fog_category} />
                  {h.lane_status && <span className="label text-muted">{LANE_STATUS_META[h.lane_status].label}</span>}
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="safety.txt" tone="ink">
          <p className="text-sm leading-relaxed">{SAFETY_NOTICE}</p>
          <p className="mt-3 text-xs text-muted">
            This is a driving-awareness aid, not a certified ADAS. It never steers or brakes and cannot reveal what the camera did not capture.
          </p>
        </Panel>
      </section>
    </div>
  );
}
