"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Badge, Button, Empty, FogBadge, Notice, PageHeader, Panel, Segmented } from "@/components/ui";
import { api } from "@/lib/api";
import { LANE_STATUS_META, ms, num, objectSummary } from "@/lib/format";
import { usePoll } from "@/lib/hooks";
import type { HistoryItem } from "@/lib/types";

const PAGE = 25;

export function HistoryPage() {
  const [source, setSource] = useState<"all" | "image" | "video">("all");
  const [page, setPage] = useState(0);
  const query = `/api/history?limit=${PAGE}&offset=${page * PAGE}${source === "all" ? "" : `&source=${source}`}`;
  const { data, error, refresh } = usePoll<{ items: HistoryItem[]; total: number }>(query, 0);
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE));

  return (
    <div className="space-y-6">
      <PageHeader
        index="08"
        title="Detection history"
        actions={
          <>
            <Segmented
              label="Source filter"
              value={source}
              onChange={(v) => {
                setSource(v);
                setPage(0);
              }}
              options={[
                { value: "all", label: "All" },
                { value: "image", label: "Images" },
                { value: "video", label: "Videos" },
              ]}
            />
            <Button
              variant="danger"
              size="sm"
              icon={<Trash2 className="size-4" />}
              disabled={!data?.total}
              onClick={async () => {
                if (!confirm("Delete all history entries? This cannot be undone.")) return;
                await api("/api/history", { method: "DELETE" });
                refresh();
              }}
            >
              Clear all
            </Button>
          </>
        }
      >
        Metadata of past analyses: fog category, lane status, detected objects and timing. No images or video frames are stored here.
      </PageHeader>
      {error && <Notice tone="danger">{error}</Notice>}
      <Panel title="history.db" meta={`${data?.total ?? 0} entries`} bodyClassName="p-0">
        {!data?.items.length ? (
          <div className="p-4">
            <Empty>No analyses recorded</Empty>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] font-mono text-xs">
              <thead>
                <tr className="border-b border-ink bg-paper text-left">
                  {["Time", "Source", "File", "Fog", "Haze", "Clarity", "Lanes", "Objects", "Processing", "Device", ""].map((h) => (
                    <th key={h} className="label px-3 py-2">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.items.map((h) => (
                  <tr key={h.id} className="border-b border-hair hover:bg-lime/20">
                    <td className="whitespace-nowrap px-3 py-2">{new Date(h.created_at * 1000).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}</td>
                    <td className="px-3"><Badge color="var(--panel)" text="var(--ink)">{h.source}</Badge></td>
                    <td className="max-w-48 truncate px-3" title={h.filename}>{h.filename || "—"}</td>
                    <td className="px-3"><FogBadge category={h.fog_category} /></td>
                    <td className="px-3 tabular">{num(h.haze_index, 0)}</td>
                    <td className="px-3 tabular">{num(h.clarity, 0)}</td>
                    <td className="px-3">{h.lane_status ? LANE_STATUS_META[h.lane_status]?.label ?? h.lane_status : "—"}</td>
                    <td className="max-w-48 truncate px-3" title={objectSummary(h.objects)}>{objectSummary(h.objects)}</td>
                    <td className="px-3 tabular">{ms(h.processing_ms)}</td>
                    <td className="max-w-40 truncate px-3" title={h.device ?? ""}>{h.device ?? "—"}</td>
                    <td className="px-3">
                      <button
                        type="button"
                        aria-label={`Delete entry ${h.filename}`}
                        className="text-muted hover:text-danger"
                        onClick={async () => {
                          await api(`/api/history/${h.id}`, { method: "DELETE" });
                          refresh();
                        }}
                      >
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
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2">
          <Button size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</Button>
          <span className="label tabular">Page {page + 1} / {pages}</span>
          <Button size="sm" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
}
