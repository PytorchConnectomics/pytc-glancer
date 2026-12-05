"use client";

import { useEffect, useMemo, useState } from "react";
import { integers } from "./chart";
import { reassignIds } from "./corrections";
import { viewerSegments } from "./ids";
import { summarizeEdits, type MergeOutcome } from "../../../../../lib/edits";
import type { GlanceReview } from "../../../../../lib/review";
import type { ErrorReport } from "./report-panel";
import { volumeOnly } from "./class-selector";

/* Manual class proofreading in bulk: one box per class, filled while reading the
 * viewer, applied together.
 *
 * A reader collects errors over a long look -- copying ids out of Neuroglancer
 * one at a time, or whole selections -- so nothing is recorded until Submit,
 * and the boxes are this browser's draft: they survive the viewer reloading
 * (the panel never remounts) and a page reload (localStorage). Submit writes the
 * same per-segment reassignments the stepper does, through `reassignIds`, so
 * every count, pie and histogram is recomputed from the merged report at once.
 * An id already in its box's class, or not in the report, is reported and left
 * alone; an id pasted into its pipeline class undoes an earlier move. */

function draftKey(shortKey: string) { return `mindglancer.class-drafts.${shortKey}`; }
function readDrafts(shortKey: string): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(draftKey(shortKey)) ?? "{}") as Record<string, string>; } catch { return {}; }
}
function writeDrafts(shortKey: string, drafts: Record<string, string>) {
  try {
    if (Object.values(drafts).some((text) => text.trim())) localStorage.setItem(draftKey(shortKey), JSON.stringify(drafts));
    else localStorage.removeItem(draftKey(shortKey));
  } catch { /* storage blocked: the draft lives in this page only */ }
}

interface Outcome { moved: number; already: string[]; unknown: string[]; }

/** Ids pasted into more than one class box. */
export function findConflicts(parsed: Record<string, string[]>) {
  const seen = new Map<string, string>(), clash = new Set<string>();
  for (const [classId, ids] of Object.entries(parsed)) for (const id of ids) {
    if (seen.has(id) && seen.get(id) !== classId) clash.add(id); else seen.set(id, classId);
  }
  return [...clash];
}

/** Every box's ids reassigned to its class, one review out. */
export function applyDrafts(review: GlanceReview, report: ErrorReport, parsed: Record<string, string[]>): Outcome & { review: GlanceReview } {
  let next = review, moved = 0;
  const already: string[] = [], unknown: string[] = [];
  for (const [classId, ids] of Object.entries(parsed)) {
    if (!ids.length) continue;
    const result = reassignIds(next, report, ids, classId);
    next = result.review; moved += result.moved.length;
    already.push(...result.already); unknown.push(...result.unknown);
  }
  return { review: next, moved, already, unknown };
}

export default function ClassEditPanel({ shortKey, report, merged, review, readOnly, onReviewChange, saveError }: {
  shortKey: string; report: ErrorReport; merged: MergeOutcome; review: GlanceReview; readOnly: boolean;
  onReviewChange: (next: GlanceReview) => void; saveError: string;
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // Read after mount so the server render and the first client render agree.
  useEffect(() => { setDrafts(readDrafts(shortKey)); }, [shortKey]);
  const edit = (id: string, text: string) => setDrafts((current) => {
    const next = { ...current, [id]: text };
    writeDrafts(shortKey, next);
    return next;
  });

  // A volume-only entry (crumbs) is not a class one can move objects into.
  const targets = useMemo(() => merged.report.classes.filter((entry) => !volumeOnly(entry)), [merged]);
  const parsed = useMemo(() => Object.fromEntries(targets.map((entry) => [entry.id, viewerSegments(drafts[entry.id] ?? "") ?? []])), [drafts, targets]);
  // One id in two boxes is two answers to one question: name it rather than let the later box win.
  const conflicts = useMemo(() => findConflicts(parsed), [parsed]);
  const pending = Object.values(parsed).reduce((sum, ids) => sum + ids.length, 0);
  const summary = summarizeEdits(merged);

  function submit() {
    if (readOnly || !pending || conflicts.length) return;
    const { review: next, ...result } = applyDrafts(review, report, parsed);
    onReviewChange(next);
    setOutcome(result);
    setDrafts({}); writeDrafts(shortKey, {});
  }

  return <section className="module class-edit" aria-label="Reassign classes">
    <header className="module-head"><h3>Reassign classes</h3><span className="module-meta">{pending ? `${integers.format(pending)} to submit` : "nothing pending"}</span></header>
    <p className="module-note">Paste segment ids into the class they belong to — bare ids, or a Neuroglancer link or state, whose shown segments are taken. Nothing changes until <strong>Submit</strong>; the boxes keep their text while you look around in the viewer.</p>
    {targets.map((entry) => <label key={entry.id} className="class-edit-field">
      <span className="class-edit-label">{entry.label}<span>{integers.format(entry.segments.length)} now{parsed[entry.id]?.length ? ` · ${integers.format(parsed[entry.id].length)} to add` : ""}</span></span>
      <textarea rows={2} value={drafts[entry.id] ?? ""} disabled={readOnly} spellCheck={false} placeholder="ids, comma or space separated"
        onChange={(event) => edit(entry.id, event.target.value)} />
    </label>)}
    {conflicts.length > 0 && <p className="inline-error" role="alert">In more than one box: {conflicts.slice(0, 12).join(", ")}{conflicts.length > 12 ? ` and ${conflicts.length - 12} more` : ""}. Keep each id in one class.</p>}
    <div className="panel-actions">
      <button className="primary" type="button" disabled={readOnly || !pending || conflicts.length > 0} onClick={submit}>Submit {pending ? integers.format(pending) : ""}</button>
      <button className="secondary" type="button" disabled={readOnly || !pending} onClick={() => { setDrafts({}); writeDrafts(shortKey, {}); }}>Clear boxes</button>
    </div>
    {outcome && <p className="panel-note" role="status">
      Moved {integers.format(outcome.moved)}.
      {outcome.already.length ? ` ${integers.format(outcome.already.length)} already in that class.` : ""}
      {outcome.unknown.length ? ` Not in the report (left alone): ${outcome.unknown.slice(0, 12).join(", ")}${outcome.unknown.length > 12 ? ` and ${outcome.unknown.length - 12} more` : ""}.` : ""}
    </p>}
    {saveError && <p className="inline-error" role="alert">{saveError}</p>}
    <p className="module-foot">{integers.format(summary.applied)} class corrections in effect on this glance. Every link to it shows them.</p>
  </section>;
}
