import { count, percent, stats, type Entry } from "./gallery-common";

type Metric = "volume" | "objects" | "count";
type Sort = { id: string; asc: boolean } | null;
export function GalleryTable({ shown, metric, setMetric, sort, setSort, openRow }: { shown: Entry[]; metric: Metric; setMetric: React.Dispatch<React.SetStateAction<Metric>>; sort: Sort; setSort: React.Dispatch<React.SetStateAction<Sort>>; openRow: (key: string) => void }) {
  const classes = new Map<string, string>();
  for (const entry of shown) for (const c of entry.frame?.stats.classes ?? entry.gallery?.classes ?? []) if (!classes.has(c.id)) classes.set(c.id, c.label);
  function metricValue(entry: Entry, id: string) {
    const source = stats(entry); const c = source?.classes.find((item) => item.id === id); if (!source || !c) return null;
    return metric === "count" ? c.objects : metric === "objects" ? (source.total_objects ? c.objects / source.total_objects : 0) : (source.total_voxels ? c.voxels / source.total_voxels : 0);
  }
  const sorted = sort ? [...shown].sort((a, b) => ((metricValue(a, sort.id) ?? -1) - (metricValue(b, sort.id) ?? -1)) * (sort.asc ? 1 : -1)) : shown;
  return <div className="gallery-table-wrap"><label>Metric <select value={metric} onChange={(e) => setMetric(e.target.value as typeof metric)}><option value="volume">% volume</option><option value="objects">% objects</option><option value="count">Count</option></select></label><table className="gallery-table"><thead><tr><th>Volume</th>{Array.from(classes, ([id, label]) => <th key={id}><button type="button" onClick={() => setSort((old) => ({ id, asc: old?.id === id ? !old.asc : false }))}>{label}</button></th>)}</tr></thead><tbody>{sorted.map((entry) => <tr key={entry.glance.key}><th><button type="button" onClick={() => openRow(entry.glance.key)}>{entry.glance.title}</button>{entry.frame && !entry.frame.current && " · stale"}</th>{Array.from(classes.keys(), (id) => { const value = metricValue(entry, id); const source = stats(entry); const c = source?.classes.find((item) => item.id === id); return <td key={id} title={c && source ? `${percent(c.objects, source.total_objects)} of objects` : undefined}>{value === null ? "—" : <><strong>{metric === "count" ? count(value) : percent(value, 1)}</strong><small>{c && `${count(c.objects)} objects`}</small></>}</td>; })}</tr>)}</tbody></table></div>;
}
