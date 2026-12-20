"use client";

import { useRef, useState, type ReactNode } from "react";
import { Upload } from "lucide-react";
import { cx } from "@/components/ui";

export function Dropzone({
  accept,
  extensions,
  maxMb,
  multiple = false,
  onFiles,
  children,
  disabled,
}: {
  accept: string;
  extensions: string[];
  maxMb: number;
  multiple?: boolean;
  onFiles: (files: File[]) => void;
  children?: ReactNode;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const take = (list: FileList | null) => {
    if (!list || !list.length) return;
    const files = Array.from(list);
    const bad = files.find((f) => !extensions.some((ext) => f.name.toLowerCase().endsWith(ext)));
    if (bad) return setError(`${bad.name}: unsupported type. Allowed: ${extensions.join(", ")}`);
    const big = files.find((f) => f.size > maxMb * 1024 * 1024);
    if (big) return setError(`${big.name} is larger than ${maxMb} MB`);
    setError(null);
    onFiles(multiple ? files : files.slice(0, 1));
  };

  return (
    <div>
      <button
        type="button"
        disabled={disabled}
        onClick={() => input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          if (!disabled) take(e.dataTransfer.files);
        }}
        className={cx(
          "flex w-full flex-col items-center justify-center gap-3 border-2 border-dashed border-ink px-6 py-10 text-center transition-colors",
          over ? "bg-lime" : "bg-panel hover:bg-lime/30",
          disabled && "cursor-not-allowed opacity-50",
        )}
      >
        <Upload className="size-7" aria-hidden />
        <span className="label text-ink">{children ?? "Drop file here or click to browse"}</span>
        <span className="label text-muted">
          {extensions.join(" · ").toUpperCase()} · max {maxMb} MB
        </span>
      </button>
      <input
        ref={input}
        type="file"
        accept={accept}
        multiple={multiple}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          take(e.target.files);
          e.target.value = "";
        }}
      />
      {error && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
