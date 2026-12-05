"use client";

import { integers, percents } from "./chart";
import type { ReportClass } from "./report-panel";

/* The class selector: one list, the same on the Semantic classes and Statistics
 * tabs (DW 2026-10-28), choosing which class the segment browser walks. All, then
 * every class with its object count and share of the segmented volume. A class
 * with no objects is listed but cannot be picked; a volume-only entry (crumbs) is
 * listed for its share and is not a class at all. */

/** A class with volume but no listed objects -- e.g. "Crumbs", the many small, short
 *  objects a report leaves out (DW 2026-10-28) -- is a share of the volume only:
 *  drawn in the pie and the list, never offered for browsing or class edits. */
export function volumeOnly(entry: { voxels: number; segments: unknown[]; segment_ids: unknown[] }) {
  return entry.voxels > 0 && !entry.segments.length && !entry.segment_ids.length;
}

export interface ClassSelectorProps {
  classes: ReportClass[];
  colours: Map<string, string>;
  selected: string | null;          // null: all classes
  onSelect: (id: string | null) => void;
  onHover?: (id: string | null) => void;
}

export default function ClassSelector({ classes, colours, selected, onSelect, onHover }: ClassSelectorProps) {
  const total = classes.reduce((sum, entry) => sum + entry.voxels, 0) || 1;
  const objects = classes.reduce((sum, entry) => sum + entry.segments.length, 0);
  const hover = (id: string | null) => onHover?.(id);
  return <section className="module" aria-label="Class">
    <header className="module-head"><h3>Class</h3><span className="module-meta">objects · volume</span></header>
    <ul className="legend class-list">
      <li>
        <button type="button" className={`legend-row results-all ${selected ? "" : "active"}`} aria-pressed={!selected} onClick={() => onSelect(null)}>
          <span className="swatch swatch-all" aria-hidden="true" />
          <span className="legend-label">All classes</span>
          <span className="legend-value">{integers.format(objects)}</span>
        </button>
      </li>
      {classes.map((entry) => <li key={entry.id}>
        {volumeOnly(entry)
          ? <div className="legend-row volume-only" onMouseEnter={() => hover(entry.id)} onMouseLeave={() => hover(null)}>
              <span className="swatch" style={{ background: colours.get(entry.id) }} aria-hidden="true" />
              <span className="legend-label">{entry.label}{entry.note ? <span className="legend-note">{entry.note}</span> : null}</span>
              <span className="legend-value">{percents.format(entry.voxels / total)}</span>
            </div>
          : <button type="button" className={`legend-row ${selected === entry.id ? "active" : ""}`} aria-pressed={selected === entry.id}
              disabled={!entry.segments.length} onClick={() => onSelect(entry.id)}
              onMouseEnter={() => hover(entry.id)} onMouseLeave={() => hover(null)}>
              <span className="swatch" style={{ background: colours.get(entry.id) }} aria-hidden="true" />
              <span className="legend-label">{entry.label}{entry.note ? <span className="legend-note">{entry.note}</span> : null}</span>
              <span className="legend-value">{integers.format(entry.segments.length)} · {percents.format(entry.voxels / total)}</span>
            </button>}
      </li>)}
    </ul>
  </section>;
}
