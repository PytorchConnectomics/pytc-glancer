"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "./session";
import { OTHER_COLOR } from "./study/[slug]/glance/[key]/chart";
import { count, percent, stats, type Entry } from "./gallery-common";
import { Column, colours } from "./gallery-objects";
import { GalleryTable } from "./gallery-table";
import { CELL_SIZES, ViewsGrid } from "./gallery-views";
import { defaults, readPrefs, parseHash, type Mode, type Prefs } from "./gallery-prefs";

export default function GalleryClient() {
  const session = useSession();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [prefs, setPrefs] = useState<Prefs>(defaults);
  const [loadedKey, setLoadedKey] = useState("");
  const [deepKey, setDeepKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [metric, setMetric] = useState<"volume" | "objects" | "count">("volume");
  const [sort, setSort] = useState<{ id: string; asc: boolean } | null>(null);
  const cache = useRef(new Map<string, string>());
  const pending = useRef<Promise<Entry[]> | null>(null);
  const storageKey = `pytc-glancer.gallery.${session?.id ?? ""}`;
  const load = useCallback((): Promise<Entry[]> => {
    if (pending.current) return pending.current;
    const promise = (async () => {
      try {
        const response = await fetch("/api/gallery", { cache: "no-store", credentials: "same-origin" });
        if (!response.ok) throw new Error(`Gallery request failed (${response.status})`);
        const data = await response.json() as { entries: Entry[] };
        setEntries(data.entries); setError(""); return data.entries;
      } catch (value) { setError(value instanceof Error ? value.message : String(value)); throw value; }
      finally { setLoading(false); pending.current = null; }
    })();
    pending.current = promise; return promise;
  }, []);
  useEffect(() => { void load().catch(() => {}); }, [load]);
  useEffect(() => {
    if (!session) return;
    const next = readPrefs(storageKey); const hash = parseHash();
    if (hash.mode) next.mode = hash.mode;
    setPrefs(next); setDeepKey(hash.key); setLoadedKey(storageKey);
    const sync = () => { const value = parseHash(); setDeepKey(value.key); if (value.mode) setPrefs((old) => ({ ...old, mode: value.mode! })); };
    window.addEventListener("hashchange", sync); return () => window.removeEventListener("hashchange", sync);
  }, [storageKey, session]);
  useEffect(() => { if (loadedKey === storageKey && session) { try { localStorage.setItem(storageKey, JSON.stringify(prefs)); } catch { /* blocked storage */ } } }, [prefs, loadedKey, session, storageKey]);
  useEffect(() => { if (deepKey && prefs.mode !== "table") document.getElementById(`gallery-${deepKey}`)?.scrollIntoView?.({ block: "start" }); }, [deepKey, prefs.mode, entries]);
  useEffect(() => {
    const valid = new Set(entries.flatMap((entry) => [...(entry.gallery ? entry.gallery.classes.map((item) => `${entry.glance.key}/${item.id}/${entry.gallery!.revision}`) : []), ...(entry.views ?? []).filter((view) => view.shot).map((view) => `view/${entry.glance.key}/${view.id}/${view.shot!.revision}`)]));
    for (const [key, url] of cache.current) if (!valid.has(key)) { URL.revokeObjectURL(url); cache.current.delete(key); }
  }, [entries]);
  useEffect(() => { const urls = cache.current; return () => { for (const url of urls.values()) URL.revokeObjectURL(url); urls.clear(); }; }, []);
  function chooseMode(mode: Mode, key?: string) { setPrefs((old) => ({ ...old, mode })); setDeepKey(key ?? null); history.replaceState(null, "", `#gallery/${mode}${key ? `/${encodeURIComponent(key)}` : ""}`); }
  function toggle(field: "hidden" | "removed", key: string) { setPrefs((old) => ({ ...old, [field]: old[field].includes(key) ? old[field].filter((v) => v !== key) : [...old[field], key] })); if (deepKey === key) setDeepKey(null); }
  const shown = entries.filter((e) => !prefs.removed.includes(e.glance.key) || deepKey === e.glance.key);
  const removed = entries.filter((e) => prefs.removed.includes(e.glance.key) && deepKey !== e.glance.key);
  return <div className="gallery">
    <section className="page-heading"><div><p className="eyebrow">Proofread volumes</p><h1>Gallery</h1></div></section>
    {error && <p className="inline-error" role="alert">{error} <button type="button" onClick={() => void load().catch(() => {})}>Retry</button></p>}
    <nav className="gallery-toolbar" aria-label="Gallery mode"><div className="gallery-mode">{(["views", "objects", "table"] as Mode[]).map((mode) => <button type="button" key={mode} aria-pressed={prefs.mode === mode} onClick={() => chooseMode(mode)}>{mode[0].toUpperCase() + mode.slice(1)}</button>)}</div></nav>
    {loading ? <div className="empty-panel"><p>Loading gallery…</p></div> : !entries.length ? <div className="empty-panel"><p>No proofread volumes yet</p></div> : <>
      <div className="gallery-toolbar"><span>Showing {shown.length} of {entries.length} volumes</span>
        <button type="button" onClick={() => setPrefs((old) => ({ ...old, hidden: [] }))}>Expand all</button>
        <button type="button" onClick={() => setPrefs((old) => ({ ...old, hidden: shown.map((e) => e.glance.key) }))}>Collapse all</button>
        {prefs.mode === "views" && <label>Image size <select value={prefs.size} onChange={(e) => setPrefs((old) => ({ ...old, size: Number(e.target.value) }))}>{CELL_SIZES.map((n) => <option key={n} value={n}>{n === 120 ? "Small" : n === 160 ? "Medium" : "Large"}</option>)}</select></label>}
        {prefs.mode === "objects" && <label>Objects per class <select value={prefs.per_class} onChange={(e) => setPrefs((old) => ({ ...old, per_class: Number(e.target.value) }))}>{[5, 10, 20, 50].map((n) => <option key={n}>{n}</option>)}</select></label>}
      </div>
      {prefs.mode === "table" ? <GalleryTable shown={shown} metric={metric} setMetric={setMetric} sort={sort} setSort={setSort} openRow={(key) => chooseMode("views", key)} />
        : prefs.mode === "views" ? <ViewsGrid shown={shown} hidden={prefs.hidden} deepKey={deepKey} size={prefs.size} cache={cache} refresh={load} onToggle={toggle} />
        : shown.map((entry, index) => {
        const key = entry.glance.key; const hidden = prefs.hidden.includes(key) && deepKey !== key; const source = stats(entry); const group = `${entry.study.folder ?? ""}/${entry.study.title}`; const previous = shown[index - 1];
        return <section className="gallery-row" id={`gallery-${key}`} key={key}>
          {(!previous || `${previous.study.folder ?? ""}/${previous.study.title}` !== group) && <h2>{entry.study.folder && `${entry.study.folder} / `}{entry.study.title}</h2>}
          <header className="gallery-row-header"><div><h3>{entry.glance.title}</h3><p>{entry.frame?.segmentation ?? entry.gallery?.segmentation ?? ""}{source && ` · ${source.classes.filter((c) => c.objects > 0).map((c) => `${count(c.objects)} ${c.label} · ${percent(c.voxels, source.total_voxels)} vol`).join(" · ")}`}</p>{entry.frame && !entry.frame.current && <span className="gallery-badge">stale</span>}{!entry.views?.some((view) => view.shot) && <span className="gallery-badge">no screenshots</span>}</div>
            <a className="gallery-action" href={`/study/${encodeURIComponent(entry.study.slug)}/glance/${encodeURIComponent(key)}`}>Open glance</a><button type="button" onClick={() => toggle("hidden", key)}>{hidden ? "Show" : "Hide"}</button><button type="button" onClick={() => toggle("removed", key)}>Remove</button>
          </header>
          {!hidden && (entry.gallery ? <div className="gallery-columns">{entry.gallery.classes.filter((item) => item.objects > 0).map((item) => <Column key={`${key}/${item.id}/${entry.gallery!.revision}`} entry={entry} item={item} colour={colours(entry.gallery!).get(item.id) ?? OTHER_COLOR} limit={prefs.per_class} cache={cache} refresh={load} />)}</div> : <p>No objects rendered yet.</p>)}
        </section>;
      })}
      <details className="gallery-removed"><summary>Removed ({removed.length})</summary>{removed.map((entry) => <p key={entry.glance.key}>{entry.glance.title} <button type="button" onClick={() => toggle("removed", entry.glance.key)}>Restore</button></p>)}{removed.length > 0 && <button type="button" onClick={() => setPrefs((old) => ({ ...old, removed: [] }))}>Restore all</button>}</details>
    </>}
  </div>;
}
