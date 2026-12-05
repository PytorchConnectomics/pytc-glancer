import { buildSlices, OTHER_COLOR } from "./study/[slug]/glance/[key]/chart";
import { count, percent, useRevisionImage, type Entry } from "./gallery-common";

type View = NonNullable<Entry["views"]>[number];
type ClassStat = NonNullable<Entry["frame"]>["stats"]["classes"][number];
export interface ViewColumnSpec { id: string; label: string; color: string }

/* The compared structures, always in this order and always present, so a
 * column means the same thing in every row and the layout never shifts; a
 * volume without one leaves that cell blank. */
export const VIEW_COLUMNS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "axon", label: "Axon" },
  { id: "dendrite", label: "Dendrite" },
  { id: "neuron_with_soma", label: "Neuron with soma" },
  { id: "glia", label: "Glia" },
  { id: "blood_vessel", label: "Blood vessel" },
];
/* Not drawn as columns: catch-alls and error buckets, not structures anyone
 * compares. They still count in the pie, as one neutral slice, so shares stay honest. */
export const UNDRAWN_CLASSES: ReadonlySet<string> = new Set(["unclassified", "crumbs", "false_merge"]);
const UNDRAWN_LABEL = "Other (unclassified, crumbs, false merge)";
export function classOf(view: View): string | undefined {
  if (view.class_id) return view.class_id;
  return view.id.startsWith("class:") ? view.id.slice("class:".length) : undefined;
}

/* The Views grid exists to compare volumes, so every row shares one column set:
 * the fixed structures above, then any other class a shown volume has (sorted
 * by name), each in the same place in every row. Colours are assigned once over
 * that shared order, so a class keeps its hue in every pie and header. */
export function viewColumns(entries: Entry[]): ViewColumnSpec[] {
  const fixed = new Set(VIEW_COLUMNS.map((c) => c.id));
  const extra = new Map<string, string>();
  for (const entry of entries) {
    for (const c of entry.frame?.stats.classes ?? []) if (c.objects > 0 && !fixed.has(c.id) && !UNDRAWN_CLASSES.has(c.id) && !extra.has(c.id)) extra.set(c.id, c.label);
    for (const view of entry.views ?? []) { const id = classOf(view); if (id && !fixed.has(id) && !UNDRAWN_CLASSES.has(id) && !extra.has(id)) extra.set(id, view.name); }
  }
  const ordered = [...VIEW_COLUMNS, ...[...extra].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: "base" }) || a.id.localeCompare(b.id))];
  const colours = new Map<string, string>();
  for (const slice of buildSlices(ordered.map((c) => ({ id: c.id, label: c.label, value: 1, members: [c.id] })))) for (const id of slice.members) colours.set(id, slice.color);
  return ordered.map((c) => ({ ...c, color: colours.get(c.id) ?? OTHER_COLOR }));
}

export const CELL_SIZES = [120, 160, 220] as const;

function arc(start: number, end: number, r: number) {
  if (end - start >= Math.PI * 2 - 1e-9) return `M ${r} 0 A ${r} ${r} 0 1 1 ${r - 0.001} 0 Z`;
  const [x1, y1] = [r + r * Math.cos(start), r + r * Math.sin(start)];
  const [x2, y2] = [r + r * Math.cos(end), r + r * Math.sin(end)];
  return `M ${r} ${r} L ${x1} ${y1} A ${r} ${r} 0 ${end - start > Math.PI ? 1 : 0} 1 ${x2} ${y2} Z`;
}

/** Composition of one volume by share of class voxels, in the shared column colours. */
export function CompositionPie({ entry, columns }: { entry: Entry; columns: ViewColumnSpec[] }) {
  const classes = entry.frame?.stats.classes ?? [];
  const byId = new Map(classes.map((c) => [c.id, c]));
  const total = entry.frame?.stats.total_voxels ?? 0;
  const parts = columns.map((col) => ({ col, c: byId.get(col.id) })).filter((p): p is { col: ViewColumnSpec; c: ClassStat } => !!p.c && p.c.voxels > 0);
  const undrawn = classes.filter((c) => UNDRAWN_CLASSES.has(c.id));
  const rest = { voxels: undrawn.reduce((n, c) => n + c.voxels, 0), objects: undrawn.reduce((n, c) => n + c.objects, 0) };
  if (rest.voxels > 0) parts.push({ col: { id: "undrawn", label: UNDRAWN_LABEL, color: OTHER_COLOR }, c: { id: "undrawn", label: UNDRAWN_LABEL, volume_um3: null, ...rest } });
  const sum = parts.reduce((n, p) => n + p.c.voxels, 0);
  if (!sum) return <div className="gallery-pie gallery-pie-empty" title="Composition available after the screenshot run" />;
  const r = 50; let angle = -Math.PI / 2;
  const label = parts.map((p) => `${p.col.label} ${percent(p.c.voxels, total)}`).join(", ");
  return <svg className={`gallery-pie${entry.frame && !entry.frame.current ? " stale" : ""}`} viewBox={`0 0 ${r * 2} ${r * 2}`} role="img" aria-label={`Composition: ${label}`}>
    {parts.map((p) => { const start = angle; angle += (p.c.voxels / sum) * Math.PI * 2; return <path key={p.col.id} d={arc(start, angle, r)} fill={p.col.color}><title>{`${p.col.label}: ${percent(p.c.voxels, total)} of volume · ${count(p.c.objects)} objects`}</title></path>; })}
  </svg>;
}

function describe(view: View, stat: ClassStat | undefined, entry: Entry) {
  const parts = [view.name];
  if (view.caption) parts.push(view.caption);
  if (stat && entry.frame) parts.push(`${percent(stat.voxels, entry.frame.stats.total_voxels)} of volume`, `${percent(stat.objects, entry.frame.stats.total_objects)} of objects`);
  const missing = view.shot?.missing_meshes?.length ?? 0;
  if (missing) parts.push(stat ? `${missing} of ${Math.min(20, stat.objects)} have no mesh` : `${missing} segments have no mesh`);
  if (!view.shot) parts.push("Screenshot pending — run shoot_views.py");
  else if (!view.current) parts.push("stale: proofreading changed after this screenshot");
  return parts.join(" · ");
}

/** One screenshot, no text on it: what it shows is in its tooltip and accessible name. */
export function ViewCell({ entry, view, cache, refresh }: { entry: Entry; view: View; cache: React.MutableRefObject<Map<string, string>>; refresh: () => Promise<Entry[]> }) {
  const key = entry.glance.key;
  const revision = view.shot?.revision;
  const url = revision ? `/api/glances/${encodeURIComponent(key)}/views/${encodeURIComponent(view.id)}/shot?rev=${encodeURIComponent(revision)}` : null;
  const { ref, sheet } = useRevisionImage(url, `view/${key}/${view.id}/${revision}`, cache, refresh);
  const stat = entry.frame?.stats.classes.find((c) => c.id === classOf(view));
  const text = describe(view, stat, entry);
  const state = !view.shot ? "pending" : !view.current ? "stale" : sheet.status;
  return <a ref={ref as React.Ref<HTMLAnchorElement>} className={`gallery-cell gallery-shot ${state}`} title={text} aria-label={text}
    href={`/study/${encodeURIComponent(entry.study.slug)}/glance/${encodeURIComponent(key)}?view=${encodeURIComponent(view.id)}`} target="_blank" rel="noopener noreferrer">
    {view.shot && sheet.status === "ready" && <img alt="" src={sheet.url} />}
  </a>;
}

export function ViewsGrid({ shown, hidden, deepKey, size, cache, refresh, onToggle }: {
  shown: Entry[]; hidden: string[]; deepKey: string | null; size: number;
  cache: React.MutableRefObject<Map<string, string>>; refresh: () => Promise<Entry[]>;
  onToggle: (field: "hidden" | "removed", key: string) => void;
}) {
  const columns = viewColumns(shown);
  const anyUser = shown.some((entry) => entry.views?.some((view) => !classOf(view)));
  const first = Math.round(size * 0.5) + 150;
  const template = `${first}px repeat(${columns.length}, ${size}px)${anyUser ? " max-content" : ""}`;
  const style = { "--gallery-cell": `${size}px`, gridTemplateColumns: template } as React.CSSProperties;
  return <div className="gallery-grid-wrap">
    <div className="gallery-grid gallery-grid-head" style={style} role="row">
      <div className="gallery-grid-corner">Volume<span className="gallery-grid-other" title={UNDRAWN_LABEL}><span className="gallery-swatch" style={{ background: OTHER_COLOR }} />Crumbs &amp; other</span></div>
      {columns.map((col) => <div key={col.id} className="gallery-grid-label" role="columnheader"><span className="gallery-swatch" style={{ background: col.color }} />{col.label}</div>)}
      {anyUser && <div className="gallery-grid-label" role="columnheader">Saved views</div>}
    </div>
    {shown.map((entry, index) => {
      const key = entry.glance.key; const isHidden = hidden.includes(key) && deepKey !== key;
      const group = `${entry.study.folder ?? ""}/${entry.study.title}`; const previous = shown[index - 1];
      const byClass = new Map((entry.views ?? []).flatMap((v) => { const id = classOf(v); return id ? [[id, v] as const] : []; }));
      const user = (entry.views ?? []).filter((v) => !classOf(v));
      return <div key={key}>
        {(!previous || `${previous.study.folder ?? ""}/${previous.study.title}` !== group) && <h2 className="gallery-grid-group">{entry.study.folder && `${entry.study.folder} / `}{entry.study.title}</h2>}
        <section className={`gallery-row gallery-grid${isHidden ? " collapsed" : ""}`} id={`gallery-${key}`} style={style} aria-label={entry.glance.title}>
          <div className="gallery-grid-first">
            {!isHidden && <CompositionPie entry={entry} columns={columns} />}
            <a className="gallery-grid-title" href={`/study/${encodeURIComponent(entry.study.slug)}/glance/${encodeURIComponent(key)}`} title={`Open ${entry.glance.title}`}>{entry.glance.title}</a>
            {entry.frame && !entry.frame.current && <span className="gallery-badge" title="Proofreading changed after the screenshots">stale</span>}
            <span className="gallery-grid-actions"><button type="button" onClick={() => onToggle("hidden", key)}>{isHidden ? "Show" : "Hide"}</button><button type="button" onClick={() => onToggle("removed", key)}>Remove</button></span>
          </div>
          {columns.map((col) => { const view = byClass.get(col.id); return isHidden || !view ? <div key={col.id} className="gallery-cell blank" aria-hidden="true" /> : <ViewCell key={`${view.id}/${view.shot?.revision ?? "pending"}`} entry={entry} view={view} cache={cache} refresh={refresh} />; })}
          {anyUser && <div className="gallery-grid-user">{!isHidden && user.map((view) => <ViewCell key={`${view.id}/${view.shot?.revision ?? "pending"}`} entry={entry} view={view} cache={cache} refresh={refresh} />)}</div>}
        </section>
      </div>;
    })}
  </div>;
}
