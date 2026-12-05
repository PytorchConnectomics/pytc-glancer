"use client";

import { useCallback, useEffect, useState } from "react";

type SavedView = { id: string; kind: "class" | "user"; name: string; caption: string | null; position?: number; state: Record<string, unknown>; current: boolean; shot: { revision: string; missing_meshes?: string[] } | null };

export default function ViewsPanel({ shortKey, requested, currentState, active, onSelect, readOnly }: {
  shortKey: string; requested: string | null; currentState: Record<string, unknown> | null; active: string | null;
  onSelect: (view: SavedView | null) => void; readOnly: boolean;
}) {
  const [views, setViews] = useState<SavedView[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [caption, setCaption] = useState("");
  const [input, setInput] = useState("");
  const [useCurrent, setUseCurrent] = useState(false);
  const [moving, setMoving] = useState(false);
  const load = useCallback(async () => {
    const response = await fetch(`/api/glances/${encodeURIComponent(shortKey)}/views`, { cache: "no-store" });
    if (!response.ok) throw new Error(`Unable to load saved views (${response.status})`);
    const data = await response.json() as { views: SavedView[] };
    setViews(data.views); setLoaded(true);
  }, [shortKey]);
  useEffect(() => { void load().catch((e) => setError(String(e))); }, [load]);
  useEffect(() => {
    if (!loaded || !requested) return;
    const view = views.find((item) => item.id === requested);
    if (view) onSelect(view); else setError("That saved view no longer exists");
    // Apply a deep link once, not again after the user selects or clears a view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, requested]);
  async function mutate(url: string, method: string, body: object) {
    setError("");
    try {
      const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!response.ok) { const data = await response.json().catch(() => ({})) as { message?: string }; throw new Error(data.message || `Request failed (${response.status})`); }
      await load(); return true;
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); return false; }
  }
  const base = `/api/glances/${encodeURIComponent(shortKey)}/views`;
  function patch(view: SavedView, body: object) { void mutate(`${base}/${encodeURIComponent(view.id)}`, "PATCH", body); }
  async function move(view: SavedView, direction: -1 | 1) {
    if (moving) return;
    const users = views.filter((item) => item.kind === "user");
    const from = users.findIndex((item) => item.id === view.id); const to = from + direction;
    if (from < 0 || to < 0 || to >= users.length) return;
    const reordered = [...users]; [reordered[from], reordered[to]] = [reordered[to], reordered[from]];
    // Normalize every position, including gaps and duplicate positions left by
    // archived views. These writes are sequential because the API has no
    // atomic reorder operation.
    setMoving(true);
    const written: SavedView[] = [];
    try {
      for (let index = 0; index < reordered.length; index++) {
        const item = reordered[index];
        if (item.position === index) continue;
        if (!await mutate(`${base}/${encodeURIComponent(item.id)}`, "PATCH", { position: index })) {
          for (const previous of written.reverse()) if (previous.position !== undefined)
            await mutate(`${base}/${encodeURIComponent(previous.id)}`, "PATCH", { position: previous.position });
          setError("Could not reorder views; reload and try again.");
          return;
        }
        written.push(item);
      }
    } finally { setMoving(false); }
  }
  return <div className="config-stack">
    {error && <p className="inline-error" role="alert">{error}</p>}
    <button className="secondary" type="button" onClick={() => onSelect(null)}>Clear selection</button>
    {!loaded && <p className="panel-note">Loading saved views…</p>}
    {views.map((view) => <section key={view.id} className="saved-view">
      <button type="button" className="secondary saved-view-choice" aria-pressed={active === view.id} onClick={() => onSelect(view)}>
        {view.shot && <img width="100" height="100" loading="lazy" alt="" src={`${base}/${encodeURIComponent(view.id)}/shot?rev=${encodeURIComponent(view.shot.revision)}`} />}
        <span className="saved-view-text"><strong>{view.name}</strong>{active === view.id && <span className="saved-view-active">Active</span>}{view.caption && <span>{view.caption}</span>}<span>{!view.shot ? "Screenshot pending" : !view.current ? "Stale" : ""}</span></span>
      </button>
      {view.kind === "user" && !readOnly && <div className="saved-view-actions">
        <button type="button" onClick={() => { const value = window.prompt("View name", view.name); if (value !== null) patch(view, { name: value }); }}>Rename</button>
        <button type="button" onClick={() => { const value = window.prompt("Caption", view.caption ?? ""); if (value !== null) patch(view, { caption: value }); }}>Edit caption</button>
        <button type="button" disabled={moving || views.filter((item) => item.kind === "user").findIndex((item) => item.id === view.id) === 0} onClick={() => void move(view, -1)}>Move up</button>
        <button type="button" disabled={moving || views.filter((item) => item.kind === "user").at(-1)?.id === view.id} onClick={() => void move(view, 1)}>Move down</button>
        <button type="button" onClick={() => { patch(view, { archived: true }); if (active === view.id) onSelect(null); }}>Archive</button>
      </div>}
    </section>)}
    {!readOnly && <form className="form-stack" onSubmit={(event) => {
      event.preventDefault();
      let body: Record<string, unknown> = { name, caption };
      if (useCurrent) body.state = currentState;
      else if (input.trim().startsWith("{")) { try { body.state = JSON.parse(input); } catch { setError("Invalid JSON state"); return; } }
      else body.link = input.trim();
      void mutate(base, "POST", body).then((ok) => { if (ok) { setName(""); setCaption(""); setInput(""); } });
    }}>
      <h3>Add view</h3>
      <p className="panel-note">Visible segmentation layers must use configured precomputed sources and have at most 200 segment IDs; at least one must list segments.</p>
      <label>Name <input value={name} required maxLength={80} onChange={(e) => setName(e.target.value)} /></label>
      <label>Caption <input value={caption} maxLength={280} onChange={(e) => setCaption(e.target.value)} /></label>
      <label><input type="checkbox" checked={useCurrent} onChange={(e) => setUseCurrent(e.target.checked)} /> Use the current frame</label>
      {!useCurrent && <label>Neuroglancer link or JSON state <textarea value={input} required onChange={(e) => setInput(e.target.value)} /></label>}
      <button className="primary" type="submit">Add view</button>
    </form>}
  </div>;
}
