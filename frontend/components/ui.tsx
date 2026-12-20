"use client";

import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { ArrowUpRight, Loader2 } from "lucide-react";
import { FOG_META, LANE_LEVEL_COLOR } from "@/lib/format";
import type { FogCategory, LaneLevel } from "@/lib/types";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
export { cx };

/** Window-style panel: blue title bar with a file-like name, like the reference design. */
export function Panel({
  title,
  meta,
  children,
  className,
  bodyClassName,
  tone = "blue",
  id,
}: {
  title: string;
  meta?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  tone?: "blue" | "ink" | "lime" | "plain";
  id?: string;
}) {
  const bar = {
    blue: "bg-blue text-white",
    ink: "bg-ink text-white",
    lime: "bg-lime text-ink",
    plain: "bg-panel text-ink border-b border-ink",
  }[tone];
  return (
    <section id={id} className={cx("border border-ink bg-panel min-w-0", className)} aria-label={title}>
      <header className={cx("flex items-center justify-between gap-3 px-3 h-8", bar)}>
        <h2 className="label truncate">{title}</h2>
        {meta != null && <div className="label tabular opacity-90 shrink-0">{meta}</div>}
      </header>
      <div className={cx("p-4", bodyClassName)}>{children}</div>
    </section>
  );
}

/** "/02  SECTION" label used above page sections. */
export function SectionLabel({ index, children }: { index: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-3">
      <span className="label text-blue">/{index}</span>
      <span className="label text-ink">{children}</span>
    </div>
  );
}

export function PageHeader({ index, title, children, actions }: { index: string; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4 border-b border-ink pb-5">
      <div className="min-w-0">
        <SectionLabel index={index}>{title}</SectionLabel>
        <h1 className="mt-2 font-mono text-3xl sm:text-4xl font-bold uppercase tracking-tight">
          {title}
          <span className="text-blue">_</span>
        </h1>
        {children && <p className="mt-2 max-w-2xl text-sm text-ink-2">{children}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

type ButtonVariant = "primary" | "secondary" | "lime" | "danger" | "ghost";
const VARIANT: Record<ButtonVariant, string> = {
  primary: "bg-blue text-white border-ink hover:bg-blue-ink",
  secondary: "bg-panel text-ink border-ink",
  lime: "bg-lime text-ink border-ink",
  danger: "bg-danger text-white border-ink",
  ghost: "bg-transparent text-ink border-transparent hover:border-ink",
};

export function Button({
  variant = "secondary",
  loading,
  icon,
  children,
  className,
  size = "md",
  ...rest
}: ComponentProps<"button"> & { variant?: ButtonVariant; loading?: boolean; icon?: ReactNode; size?: "sm" | "md" }) {
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      className={cx(
        "label inline-flex items-center justify-center gap-2 border select-none whitespace-nowrap",
        size === "sm" ? "h-8 px-3" : "h-10 px-4",
        variant !== "ghost" && "brut-shadow brut-press",
        "disabled:opacity-45 disabled:cursor-not-allowed",
        VARIANT[variant],
        className,
      )}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function LinkButton({ href, children, variant = "secondary", className }: { href: string; children: ReactNode; variant?: ButtonVariant; className?: string }) {
  return (
    <Link
      href={href}
      className={cx("label inline-flex h-10 items-center justify-between gap-3 border px-4 brut-shadow brut-press", VARIANT[variant], className)}
    >
      {children}
      <ArrowUpRight className="size-4" aria-hidden />
    </Link>
  );
}

export function Badge({ children, color = "var(--ink)", text = "#fff", className }: { children: ReactNode; color?: string; text?: string; className?: string }) {
  return (
    <span className={cx("label inline-flex items-center gap-1.5 px-2 py-0.5 border border-ink", className)} style={{ background: color, color: text }}>
      {children}
    </span>
  );
}

export function FogBadge({ category, className }: { category: FogCategory | null | undefined; className?: string }) {
  if (!category) return <Badge color="var(--panel)" text="var(--muted)">n/a</Badge>;
  const m = FOG_META[category];
  return (
    <Badge color={m.color} text={m.text} className={className}>
      {m.label}
    </Badge>
  );
}

export function Stat({ label, value, hint, className }: { label: string; value: ReactNode; hint?: ReactNode; className?: string }) {
  return (
    <div className={cx("min-w-0", className)}>
      <div className="label text-muted">{label}</div>
      <div className="mt-1 font-mono text-xl font-semibold tabular truncate">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted truncate">{hint}</div>}
    </div>
  );
}

/** Segmented bar meter, like the SKILLS.EXE progress bars in the reference. */
export function Meter({ value, color = "var(--blue)", segments = 20, label }: { value: number | null | undefined; color?: string; segments?: number; label?: string }) {
  const v = value == null ? 0 : Math.max(0, Math.min(1, value));
  const filled = Math.round(v * segments);
  return (
    <div className="flex gap-[2px]" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)} aria-label={label}>
      {Array.from({ length: segments }, (_, i) => (
        <span key={i} className="h-3 flex-1 border border-ink/20" style={{ background: i < filled ? color : "transparent" }} />
      ))}
    </div>
  );
}

export function ConfidenceRow({ label, value, level }: { label: string; value: number | null | undefined; level?: LaneLevel | null }) {
  const color = level ? LANE_LEVEL_COLOR[level] : "var(--muted)";
  return (
    <div>
      <div className="flex items-center justify-between">
        <span className="label text-ink-2">{label}</span>
        <span className="label tabular" style={{ color: value == null ? "var(--muted)" : "var(--ink)" }}>
          {value == null ? "NOT FOUND" : `${Math.round(value * 100)}% · ${level?.toUpperCase()}`}
        </span>
      </div>
      <div className="mt-1.5">
        <Meter value={value} color={color} label={`${label} confidence`} />
      </div>
    </div>
  );
}

export function Toggle({ checked, onChange, label, description, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string; disabled?: boolean }) {
  return (
    <label className={cx("flex items-start justify-between gap-4 py-2", disabled && "opacity-50")}>
      <span className="min-w-0">
        <span className="label block text-ink">{label}</span>
        {description && <span className="mt-0.5 block text-xs text-muted">{description}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx("relative h-6 w-11 shrink-0 border border-ink transition-colors", checked ? "bg-blue" : "bg-panel")}
      >
        <span className={cx("absolute left-0 top-0.5 size-[18px] border border-ink bg-panel transition-transform", checked ? "translate-x-[22px]" : "translate-x-0.5")} />
      </button>
    </label>
  );
}

export function RangeField({
  label,
  value,
  onChange,
  min,
  max,
  step,
  format = (v) => v.toFixed(2),
  disabled,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step: number;
  format?: (v: number) => string;
  disabled?: boolean;
}) {
  return (
    <label className={cx("block py-2", disabled && "opacity-50")}>
      <span className="flex justify-between">
        <span className="label text-ink">{label}</span>
        <span className="label tabular text-ink-2">{format(value)}</span>
      </span>
      <input
        type="range"
        className="mt-2 w-full"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

export function SelectField<T extends string | number>({
  label,
  value,
  onChange,
  options,
  disabled,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  disabled?: boolean;
}) {
  return (
    <label className="block py-2">
      <span className="label text-ink">{label}</span>
      <select
        className="mt-1.5 h-9 w-full border border-ink bg-panel px-2 font-mono text-sm"
        value={String(value)}
        disabled={disabled}
        onChange={(e) => {
          const raw = e.target.value;
          const match = options.find((o) => String(o.value) === raw);
          if (match) onChange(match.value);
        }}
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex border border-ink">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx("label h-8 px-3 border-r border-ink last:border-r-0", value === o.value ? "bg-ink text-white" : "bg-panel hover:bg-lime")}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Notice({ tone = "info", children, title }: { tone?: "info" | "warn" | "danger" | "ok"; children: ReactNode; title?: string }) {
  const color = { info: "var(--blue)", warn: "var(--warn)", danger: "var(--danger)", ok: "var(--ok)" }[tone];
  return (
    <div role={tone === "danger" ? "alert" : "status"} className="flex gap-3 border border-ink bg-panel p-3" style={{ borderLeft: `6px solid ${color}` }}>
      <div className="min-w-0 text-sm">
        {title && <div className="label mb-1 text-ink">{title}</div>}
        <div className="text-ink-2">{children}</div>
      </div>
    </div>
  );
}

export function KeyValue({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="divide-y divide-hair">
      {rows.map(([k, v]) => (
        <div key={k} className="flex items-start justify-between gap-4 py-1.5">
          <dt className="label text-muted shrink-0">{k}</dt>
          <dd className="font-mono text-xs text-right tabular break-words min-w-0">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Decorative crosshair marks for viewport corners. */
export function Crosshairs() {
  const mark = "absolute size-3 text-white/70";
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0">
      {["left-2 top-2", "right-2 top-2", "left-2 bottom-2", "right-2 bottom-2"].map((pos) => (
        <svg key={pos} className={cx(mark, pos)} viewBox="0 0 12 12">
          <path d="M6 0v12M0 6h12" stroke="currentColor" strokeWidth="1" />
        </svg>
      ))}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="label border border-dashed border-ink/40 p-6 text-center text-muted">{children}</div>;
}
