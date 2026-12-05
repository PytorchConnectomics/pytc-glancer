"use client";

import { useEffect, useMemo, useState } from "react";
import { Histogram, Pie, buildSlices, integers, percents, type Bin } from "./chart";
import ClassSelector, { volumeOnly } from "./class-selector";
import { clampGroupSize } from "./paging";
import type { ErrorReport, ReportSegment, Selection } from "./report-panel";
import SegmentBrowser, { type Order } from "./segment-browser";

/* The results view: a reader looking at a finished segmentation, not proofreading it.
 *
 * Each tab is a stack of modules with one job each (DW 2026-10-28: "lack of
 * boundary of modules ... make it clean"):
 *
 *   Semantic classes   Segments (browser) · Class (selector) · Composition (pie)
 *   Statistics         Segments (browser) · Class (selector) · Distributions · Summary
 *   Proofread classes  Segments (browser) · then the class boxes (class-edit-panel)
 *
 * The browser is first on every tab so it never moves. All tabs walk one list --
 * all classes or one class (DW 2026-10-27: clicking classes on and off was
 * confusing), then at most one histogram bin -- a batch at a time in the order
 * chosen. That state lives here rather than per tab, so a bin picked under
 * Statistics still holds on the other tabs and the viewer always shows the batch
 * the browser names. Nothing here writes; the report it reads already carries the
 * reader's class corrections. */

export { volumeOnly };
export type ResultsView = "classes" | "statistics" | "edit";
type Metric = "length" | "volume";
interface Member { segment: ReportSegment; classId: string; }
interface BinPick { metric: Metric; id: string; from: number; to: number; }

const MAX_BINS = 10;
/* Neutral, not a series colour: crumbs are the rest of the volume, not a class. */
const VOLUME_ONLY_GREY = "#a3a9ad";
/* Smaller than the proofreading panels' 100: a batch here is for looking at, and 30 objects stay legible in 3D (DW 2026-10-27). */
const DEFAULT_BATCH = 30;
const METRICS: { id: Metric; label: string; unit: string; measure: (segment: ReportSegment) => number | null }[] = [
  { id: "length", label: "Skeleton length", unit: "µm", measure: (segment) => segment.length_um },
  { id: "volume", label: "Volume", unit: "µm³", measure: (segment) => segment.volume_um3 }
];

/* Round bin edges read as written: 2, 20, 0.005 -- never 2.0. */
const significant = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 2 });
function amount(value: number) { return value >= 100 ? integers.format(value) : significant.format(value); }

/** At most MAX_BINS log-spaced bins with round edges (1-2-5, 1-3, or whole decades,
 *  the finest that fits). Lengths and volumes here run from crumbs to whole cells,
 *  four decades or more, so equal-width bins would put nearly everything in the
 *  first bar. Values that are missing or not positive fall in no bin. */
export function logBins<T>(items: T[], measure: (item: T) => number | null): Bin<T>[] {
  const values = items.map(measure).filter((value): value is number => value !== null && Number.isFinite(value) && value > 0);
  if (!values.length) return [];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const ladders = [[1, 2, 5], [1, 3], [1]];
  let edges: number[] = [];
  for (const ladder of ladders) {
    edges = [];
    for (let decade = Math.floor(Math.log10(lo)); edges.at(-1) === undefined || (edges.at(-1) as number) <= hi; decade += 1)
      for (const step of ladder) edges.push(step * 10 ** decade);
    // Keep one edge at or below the smallest value and one above the largest.
    const first = Math.max(0, edges.findIndex((edge) => edge > lo) - 1);
    const last = edges.findIndex((edge) => edge > hi);
    edges = edges.slice(first, last + 1);
    if (edges.length - 1 <= MAX_BINS) break;
  }
  const bins: Bin<T>[] = edges.slice(0, -1).map((from, index) => ({
    id: `bin-${index}`, from, to: edges[index + 1], label: `${amount(from)}–${amount(edges[index + 1])}`, members: []
  }));
  for (const item of items) {
    const value = measure(item);
    if (value === null || !Number.isFinite(value) || value <= 0) continue;
    const bin = bins.find((entry) => value >= entry.from && value < entry.to) ?? bins.at(-1);
    bin?.members.push(item);
  }
  return bins;
}

export default function ResultsPanel({ report, view, onSelect, layout = "", onLayout }: {
  report: ErrorReport; view: ResultsView; onSelect: (selection: Selection | null) => void; layout?: string; onLayout?: (layout: string) => void;
}) {
  const [classId, setClassId] = useState<string | null>(null);   // null: all classes
  const [bin, setBin] = useState<BinPick | null>(null);
  const [batch, setBatch] = useState(DEFAULT_BATCH);
  const [batchText, setBatchText] = useState(String(DEFAULT_BATCH));
  const [order, setOrder] = useState<Order>("large");
  const [page, setPage] = useState(0);
  /* The stored glance is what a link opens with; the panel replaces it only once
   * the reader asks for something, so opening the panel does not move the view. */
  const [touched, setTouched] = useState(false);
  const [hovered, setHovered] = useState<string | null>(null);

  /* Colour follows the class in report order, as in the other charts; empty
   * classes keep their slot so a neighbour's colour does not shift. */
  const colours = useMemo(() => new Map(buildSlices(report.classes.map((entry) => ({ id: entry.id, label: entry.label, value: Math.max(entry.voxels, 1), members: [entry] })))
    .map((slice) => [slice.id, volumeOnly(report.classes.find((entry) => entry.id === slice.id)!) ? VOLUME_ONLY_GREY : slice.color])), [report]);
  /* The pie draws volume share; colours come from the map above so the pie and
   * the class list agree, and an empty class draws no slice but keeps its row. */
  const slices = useMemo(() => {
    let angle = -Math.PI / 2;
    const all = report.classes.reduce((sum, other) => sum + other.voxels, 0) || 1;
    return report.classes.filter((entry) => entry.voxels > 0).map((entry) => {
      const share = entry.voxels / all;
      const start = angle; angle += share * Math.PI * 2;
      return { id: entry.id, label: entry.label, value: entry.voxels, members: [entry], color: colours.get(entry.id) ?? "#6f818d", share, start, end: angle };
    });
  }, [report, colours]);
  const everyone = useMemo<Member[]>(() => report.classes.flatMap((entry) => entry.segments.map((segment) => ({ segment, classId: entry.id }))), [report]);
  const inClasses = useMemo(() => classId ? everyone.filter((member) => member.classId === classId) : everyone, [everyone, classId]);
  const histograms = useMemo(() => METRICS.map((metric) => ({ ...metric, bins: logBins(inClasses, (member) => metric.measure(member.segment)) })), [inClasses]);
  const filtered = useMemo(() => {
    const metric = METRICS.find((entry) => entry.id === bin?.metric);
    const kept = bin && metric ? inClasses.filter((member) => { const value = metric.measure(member.segment); return value !== null && value >= bin.from && value < bin.to; }) : inClasses;
    // Large first by voxels, long first by skeleton length; an object with no skeleton sorts last.
    const key = (member: Member) => order === "large" ? member.segment.voxels ?? member.segment.volume_um3 ?? 0 : member.segment.length_um ?? -1;
    return [...kept].sort((left, right) => key(right) - key(left));
  }, [inClasses, bin, order]);
  const pages = Math.max(1, Math.ceil(filtered.length / batch));
  const current = Math.min(page, pages - 1);
  // Memoised: the effect below hands it to the page, and a fresh array each render would loop.
  const shown = useMemo(() => filtered.slice(current * batch, (current + 1) * batch), [filtered, current, batch]);

  useEffect(() => {
    if (!touched) return;
    if (!shown.length) return onSelect({ id: "results:none", segments: [] });
    // One object is centred on; a batch keeps the glance's own position, since
    // the mean of scattered objects is nowhere in particular.
    onSelect({ id: `results:${classId ?? "all"}:${bin?.metric ?? ""}${bin?.id ?? ""}:${order}:${batch}:${current}`,
      segments: shown.map((member) => member.segment.id), centroid_um: shown.length === 1 ? shown[0].segment.centroid_um : null });
  }, [touched, shown]);  // eslint-disable-line react-hooks/exhaustive-deps -- `shown` already carries the filter

  function change(apply: () => void) { apply(); setPage(0); setTouched(true); }
  const pickClass = (id: string | null) => change(() => setClassId(id));
  const pickBin = (metric: Metric, id: string | null) => change(() => {
    const found = histograms.find((entry) => entry.id === metric)?.bins.find((entry) => entry.id === id);
    setBin(found ? { metric, id: found.id, from: found.from, to: found.to } : null);
  });

  const classNames = classId ? report.classes.find((entry) => entry.id === classId)?.label ?? classId : "All classes";
  const binMetric = METRICS.find((entry) => entry.id === bin?.metric);
  const binName = bin && binMetric ? `${binMetric.label.toLowerCase()} ${amount(bin.from)}–${amount(bin.to)} ${binMetric.unit}` : "";

  const browser = <SegmentBrowser scope={classNames} detail={binName} onClearDetail={() => bin && pickBin(bin.metric, null)}
    count={filtered.length} batch={batch} batchText={batchText}
    onBatchText={(text) => { setBatchText(text); const value = clampGroupSize(text); if (value !== null) change(() => setBatch(value)); }}
    order={order} onOrder={(next) => change(() => setOrder(next))}
    page={current} pages={pages} shown={shown.length} onPage={(next) => { setPage(next); setTouched(true); }}
    live={touched} onShow={() => setTouched(true)} layout={layout} onLayout={onLayout} />;
  const selector = <ClassSelector classes={report.classes} colours={colours} selected={classId} onSelect={pickClass} onHover={setHovered} />;
  const notes = report.notes && <p className="module-foot">{report.notes}</p>;

  return <div className="results">
    {browser}

    {view === "classes" && <>
      {selector}
      <section className="module" aria-label="Composition">
        <header className="module-head"><h3>Composition</h3><span className="module-meta">share of segmented volume</span></header>
        <figure className="pie-figure">
          <Pie slices={slices} selected={classId} hovered={hovered} onHover={setHovered}
            onSelect={(id) => { const entry = report.classes.find((item) => item.id === id); if (id && entry && !volumeOnly(entry)) pickClass(id); }}
            label={`Share of segmented volume by class for ${report.dataset}`}
            describe={(slice) => `${slice.label}, ${percents.format(slice.share)} of volume` + (volumeOnly(slice.members[0]) ? "" : `, ${integers.format(slice.members[0].segments.length)} objects`)} />
          <figcaption className="pie-readout" aria-live="polite">
            {(() => {
              const over = slices.find((slice) => slice.id === hovered);
              if (!over) return <><strong>{integers.format(everyone.length)}</strong><span>objects</span></>;
              return <><strong>{percents.format(over.share)}</strong><span>{over.label}{volumeOnly(over.members[0]) ? "" : ` · ${integers.format(over.members[0].segments.length)} objects`}</span></>;
            })()}
          </figcaption>
        </figure>
      </section>
      {notes}
    </>}

    {view === "statistics" && <>
      {selector}
      <section className="module" aria-label="Distributions">
        <header className="module-head"><h3>Distributions</h3><span className="module-meta">{classNames}</span></header>
        <p className="module-note">Click a bar to walk only that range; click it again to clear.</p>
        {histograms.map((metric) => <div key={metric.id} className="results-histogram">
          <h4 className="module-subhead">{metric.label} ({metric.unit})</h4>
          {metric.bins.length
            ? <Histogram bins={metric.bins} unit={metric.unit} label={`${metric.label} of ${classNames}`}
                selected={bin?.metric === metric.id ? bin.id : null} onSelect={(id) => pickBin(metric.id, id)} />
            : <p className="module-note">Not measured for these objects.</p>}
        </div>)}
      </section>
      <section className="module" aria-label="Summary">
        <header className="module-head"><h3>Summary</h3><span className="module-meta">every class</span></header>
        <table className="report-table results-table">
          <thead><tr><th scope="col">Class</th><th scope="col">Objects</th><th scope="col">Volume µm³</th><th scope="col">Median length µm</th></tr></thead>
          <tbody>{report.classes.filter((entry) => entry.segments.length).map((entry) => {
            const lengths = entry.segments.map((segment) => segment.length_um).filter((value): value is number => value !== null).sort((a, b) => a - b);
            return <tr key={entry.id}><th scope="row">{entry.label}</th><td>{integers.format(entry.segments.length)}</td>
              <td>{entry.volume_um3 === null ? "—" : amount(entry.volume_um3)}</td><td>{lengths.length ? amount(lengths[Math.floor(lengths.length / 2)]) : "—"}</td></tr>;
          })}</tbody>
        </table>
      </section>
      {notes}
    </>}
  </div>;
}
