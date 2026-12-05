"use client";

import { integers } from "./chart";
import { MAX_GROUP_SIZE } from "./paging";

/* The segment browser: the one module every results tab shares, in the same place
 * at the top (DW 2026-10-28). It names what is being walked (the class, and a
 * histogram range if one is picked), how many objects that is and where the
 * current batch sits in it, and holds the walk's settings: batch size, order,
 * previous / next. It owns no state; the results panel does, so every tab shows
 * the same walk. */

export type Order = "large" | "long";
const ORDERS: ReadonlyArray<readonly [Order, string]> = [["large", "Large first"], ["long", "Long first"]];
/* Neuroglancer layout names; "" keeps the glance's stored layout. */
export const LAYOUTS: ReadonlyArray<readonly [string, string]> = [
  ["", "As saved"], ["3d", "3D"], ["xy-3d", "XY + 3D"], ["xy", "XY"], ["4panel", "4 panels"], ["4panel-alt", "4 panels (alt)"]
];

export interface SegmentBrowserProps {
  scope: string;                    // "All classes" or a class label
  detail: string;                   // a histogram range, or ""
  onClearDetail: () => void;
  count: number;                    // objects in scope
  batch: number;
  batchText: string;
  onBatchText: (text: string) => void;
  order: Order;
  onOrder: (order: Order) => void;
  page: number;
  pages: number;
  shown: number;                    // objects in the current batch
  onPage: (page: number) => void;
  live: boolean;                    // the viewer is following this walk
  onShow: () => void;
  layout?: string;                  // the viewer layout every batch opens in ("" = as saved)
  onLayout?: (layout: string) => void;
}

export default function SegmentBrowser(props: SegmentBrowserProps) {
  const { scope, detail, onClearDetail, count, batch, batchText, onBatchText, order, onOrder, page, pages, shown, onPage, live, onShow, layout = "", onLayout } = props;
  const first = count ? page * batch + 1 : 0;
  const last = page * batch + shown;
  const done = count ? last / count : 0;
  return <section className="module browser" aria-label="Segments">
    <header className="module-head">
      <h3>Segments</h3>
      <span className="module-meta">{integers.format(count)} objects</span>
    </header>
    <p className="browser-scope" aria-live="polite">
      <strong>{scope}</strong>
      {detail && <> · {detail} <button type="button" className="text-button inline" onClick={onClearDetail}>clear</button></>}
    </p>
    <div className="browser-settings">
      <label className="browser-batch">Batch
        <input className="count-input" type="number" inputMode="numeric" min={1} max={MAX_GROUP_SIZE} value={batchText}
          onChange={(event) => onBatchText(event.target.value)} />
      </label>
      <div className="grouping-toggle browser-order" role="radiogroup" aria-label="Order">
        {ORDERS.map(([id, label]) => <label key={id} className={order === id ? "active" : ""}>
          <input type="radio" name="results-order" checked={order === id} onChange={() => onOrder(id)} />{label}
        </label>)}
      </div>
    </div>
    {onLayout && <label className="browser-layout">Layout
      <select value={layout} onChange={(event) => onLayout(event.target.value)} aria-label="Viewer layout for every batch">
        {LAYOUTS.map(([id, label]) => <option key={id || "saved"} value={id}>{label}</option>)}
      </select>
    </label>}
    <div className="browser-pager">
      <button className="secondary" type="button" disabled={page === 0} onClick={() => onPage(page - 1)}>← Previous</button>
      <div className="browser-progress">
        <span className="browser-range">{count ? `${integers.format(first)}–${integers.format(last)} of ${integers.format(count)}` : "None"}</span>
        <div className="progress-track" role="progressbar" aria-label="Position in the list" aria-valuemin={0} aria-valuemax={count} aria-valuenow={last}>
          <div className="progress-fill" style={{ width: `${Math.round(done * 1000) / 10}%` }} />
        </div>
        <span className="browser-page">batch {integers.format(Math.min(page + 1, pages))} of {integers.format(pages)}</span>
      </div>
      <button className="secondary" type="button" disabled={page >= pages - 1} onClick={() => onPage(page + 1)}>Next →</button>
    </div>
    {!live && <button className="primary" type="button" disabled={!count} onClick={onShow}>Show in the viewer</button>}
  </section>;
}
