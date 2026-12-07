"use client";

import { ImageIcon, Upload } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { api, errorText } from "../lib/api";
import { Button } from "./button";
import { Problem } from "./ui";

export function ImageAssetSettings<T>({ label, removeLabel, path, maxBytes, icon = false, url, onSaved }: {
  label: string; removeLabel: string; path: string; maxBytes: number; icon?: boolean; url?: string | null; onSaved(result: T): void | Promise<void>;
}) {
  const input = useRef<HTMLInputElement>(null);
  const helpId = useId();
  const [draft, setDraft] = useState<{ file: File; preview: string }>();
  const [busy, setBusy] = useState<"upload" | "remove">();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const formats = icon ? "PNG、JPEG、WebP 或 ICO" : "PNG、JPEG 或 WebP";
  const limit = maxBytes / 1024 >= 1024 ? maxBytes / (1024 * 1024) + " MiB" : maxBytes / 1024 + " KiB";
  const preview = draft?.preview ?? url;

  useEffect(() => {
    if (draft) return () => URL.revokeObjectURL(draft.preview);
  }, [draft]);

  function choose(file?: File) {
    setDraft(undefined);
    setError("");
    setNotice("");
    if (!file) return;
    if (!(icon ? /\.(png|jpe?g|webp|ico)$/i : /\.(png|jpe?g|webp)$/i).test(file.name)) {
      setError("请选择 " + formats + " 图片。");
    } else if (!file.size || file.size > maxBytes) {
      setError("请选择非空且不超过 " + limit + " 的图片。");
    } else {
      setDraft({ file, preview: URL.createObjectURL(file) });
      void save(file);
      return;
    }
    if (input.current) input.current.value = "";
  }

  async function save(file?: File) {
    if (busy) return;
    const method = file ? "PUT" : "DELETE";
    setBusy(file ? "upload" : "remove");
    setError("");
    setNotice("");
    try {
      const result = await api<T>(path, undefined, { method, body: file, signal: AbortSignal.timeout(30_000) });
      await onSaved(result);
      setDraft(undefined);
      if (input.current) input.current.value = "";
      setNotice(label + (file ? "已更新。" : "已移除。"));
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(undefined);
    }
  }

  return <div className="site-asset" role="group" aria-label={label}>
    <div className="site-asset-preview">{preview ? <img src={preview} alt={label + "预览"} /> : <ImageIcon size={19} aria-hidden="true" />}</div>
    <div className="site-asset-info">
      <strong>{label}</strong>
      <small className="field-help" id={helpId}>{formats} · 最大 {limit}</small>
      {draft && <small className="site-asset-filename" title={draft.file.name}>{draft.file.name}</small>}
    </div>
    <div className="inline-actions site-asset-actions">
      <label className="button secondary compact site-asset-picker">
        <Upload size={13} aria-hidden="true" /><span>{busy === "upload" ? "正在保存…" : "选择并保存"}</span>
        <input ref={input} aria-label="选择并保存" aria-describedby={helpId} type="file" disabled={Boolean(busy)}
          accept={".png,.jpg,.jpeg,.webp" + (icon ? ",.ico" : "")} onChange={event => choose(event.currentTarget.files?.[0])} />
      </label>
      {draft && !busy && <Button type="button" size="compact" onClick={() => void save(draft.file)}>重试保存</Button>}
      {url && <Button type="button" size="compact" variant="ghost" disabled={Boolean(busy)} onClick={() => void save()}>
        {busy === "remove" ? "正在移除…" : removeLabel}
      </Button>}
    </div>
    <Problem message={error} />
    {notice && <div className="notice good" role="status">{notice}</div>}
  </div>;
}
