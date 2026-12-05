import { useEffect, useRef, useState } from "react";
import type { GalleryManifest } from "../lib/gallery";

export interface Entry {
  study: { slug: string; title: string; folder: string | null };
  glance: { key: string; title: string; url_base: string; state: string | Record<string, unknown> };
  report_updated_at: number | null;
  review_updated_at: number;
  gallery: (GalleryManifest & { revision: string }) | null;
  stale: boolean;
  frame?: { segmentation: string; current: boolean; stats: { total_voxels: number; total_objects: number; classes: Array<{ id: string; label: string; objects: number; voxels: number; volume_um3: number | null }> } } | null;
  views?: Array<{ id: string; kind: "class" | "user"; class_id?: string; name: string; caption: string | null; provisional?: boolean; current: boolean; shot: { revision: string; missing_meshes?: string[] } | null }>;
}
type SheetState = { status: "idle" | "loading" | "error"; url?: never } | { status: "ready"; url: string };

export const percent = (part: number, total: number) => {
  const share = total > 0 ? part / total : 0;
  return share > 0 && share < 0.001 ? "<0.1%" : `${(100 * share).toFixed(1)}%`;
};
export const count = (value: number) => value.toLocaleString();
const date = (value: string) => new Date(value).toLocaleDateString();
export function useRevisionImage(url: string | null, cacheKey: string, cache: React.MutableRefObject<Map<string, string>>, refresh: () => Promise<Entry[]>) {
  const ref = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [sheet, setSheet] = useState<SheetState>({ status: "idle" });
  useEffect(() => {
    const node = ref.current; if (!node) return;
    if (typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver((entries) => { if (entries.some((value) => value.isIntersecting)) { setVisible(true); observer.disconnect(); } }, { rootMargin: "300px" });
    observer.observe(node); return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || !url) return;
    let cancelled = false;
    const existing = cache.current.get(cacheKey);
    if (existing) { setSheet({ status: "ready", url: existing }); return; }
    setSheet({ status: "loading" });
    void (async () => {
      try {
        const response = await fetch(url, { credentials: "same-origin" });
        if (response.status === 409) { await refresh(); if (!cancelled) setSheet({ status: "error" }); return; }
        if (!response.ok) throw new Error("Image unavailable");
        const objectUrl = URL.createObjectURL(await response.blob());
        try { const image = new Image(); image.src = objectUrl; await image.decode(); } catch (error) { URL.revokeObjectURL(objectUrl); throw error; }
        if (cancelled) { URL.revokeObjectURL(objectUrl); return; }
        cache.current.set(cacheKey, objectUrl); setSheet({ status: "ready", url: objectUrl });
      } catch { if (!cancelled) setSheet({ status: "error" }); }
    })();
    return () => { cancelled = true; };
  }, [visible, url, cacheKey, cache, refresh]);
  return { ref, sheet };
}


export function stats(entry: Entry) { return entry.frame?.stats ?? entry.gallery; }
