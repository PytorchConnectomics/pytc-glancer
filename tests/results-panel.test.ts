import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import GlanceClient from "../app/study/[slug]/glance/[key]/glance-client";
import ResultsPanel, { logBins } from "../app/study/[slug]/glance/[key]/results-panel";
import { emptyReview } from "../lib/review";

const state = {
  dimensions: { z: [1.25e-8, "m"], y: [1e-8, "m"], x: [1e-8, "m"] },
  layers: [
    { type: "image", name: "sample.zarr", source: "gs+ngauth+https://auth.example/donglai_public/sample.zarr/|zarr2:" },
    { type: "segmentation", name: "old seg", source: "gs+ngauth+https://auth.example/donglai_public/old/|neuroglancer-precomputed:", segments: [] },
    { type: "segmentation", name: "proofread", source: "gs+ngauth+https://auth.example/donglai_public/proof/|neuroglancer-precomputed:", segments: ["9"] }
  ]
};
const study = {
  id: "study-id", title: "Fixture study", slug: "fixture-study", description: null, archived_at: null,
  glances: [{ id: "glance-id", short_key: "key", short_name: null, title: "Sample volume", url_base: "https://neuroglancer-demo.appspot.com",
    state: JSON.stringify(state), source_path: null, position: 1, archived_at: null, created_at: 1, updated_at: 2, shareable_link: "https://x/ng/key" }]
};
const seg = (id: string, voxels: number, length: number | null) =>
  ({ id, voxels, volume_um3: voxels / 1000, centroid_um: [1, 2, 3] as [number, number, number], radius_um: null, length_um: length, margin: null, quality: null });
const report = {
  dataset: "sample", generated_at: "2026-10-27", segmentation: "proofread", voxel_volume_um3: 1e-3, notes: null, total_voxels: 0,
  classes: [
    { id: "axon", label: "Axon", voxels: 600, volume_um3: 0.6, labels: 3, note: null, margin_label: null, segment_ids: [], segments: [seg("1", 100, 500), seg("2", 200, 20), seg("3", 300, 200)] },
    { id: "dendrite", label: "Dendrite", voxels: 9000, volume_um3: 9, labels: 2, note: null, margin_label: null, segment_ids: [], segments: [seg("4", 4000, 30), seg("5", 5000, null)] },
    { id: "glia", label: "Glia", voxels: 0, volume_um3: 0, labels: 0, note: null, margin_label: null, segment_ids: [], segments: [] }
  ],
  figures: [], axons: []
};

function click(dom: JSDOM, element: Element) { element.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); }
function button(text: RegExp) {
  const match = [...document.querySelectorAll("button")].find((entry) => text.test(entry.textContent ?? ""));
  assert.ok(match, `Expected a button ${text}`);
  return match;
}
function shownSegments() {
  const src = document.querySelector("iframe")?.getAttribute("src") ?? "";
  return (JSON.parse(decodeURIComponent(src.split("#!")[1] ?? "{}")) as typeof state).layers[2].segments;
}

test("results panel renders every class when the chart folds a long tail", () => {
  const classes = Array.from({ length: 18 }, (_, i) => ({ ...report.classes[2], id: `class_${i}`, label: `Class ${i}` }));
  const html = renderToStaticMarkup(createElement(ResultsPanel, { report: { ...report, classes }, view: "classes", onSelect: () => {} }));
  assert.match(html, /Class 17/);
});

test("log bins: at most ten, round edges, every positive value in exactly one", () => {
  const values = Array.from({ length: 500 }, (_, index) => 0.0003 * 1.03 ** index);   // 0.0003 .. ~800, over six decades
  const bins = logBins(values, (value) => value);
  assert.ok(bins.length <= 10 && bins.length > 0);
  assert.equal(bins.reduce((sum, bin) => sum + bin.members.length, 0), values.length);
  for (const [index, bin] of bins.entries()) if (index) assert.equal(bin.from, bins[index - 1].to);
  assert.deepEqual(logBins([0, null, -1], (value) => value), []);
  assert.equal(logBins([1, 2, 3, 4], (value) => value).length <= 10, true);
});

test("results view: classes and a bin filter one batch, walked large or small first", async () => {
  const dom = new JSDOM("<!doctype html><html><body><div id=app></div></body></html>", { url: "https://mind.example/study/fixture-study/glance/key" });
  for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, MouseEvent: dom.window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "https://mind.example");
    if (url.pathname === "/api/studies/fixture-study") return Response.json(study);
    if (url.pathname === "/api/glances/key/report") return Response.json(report);
    if (url.pathname === "/api/glances/key/review") return Response.json(emptyReview());
    throw new Error(`Unexpected fetch: ${url.pathname}`);
  }) as typeof fetch;
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const root = createRoot(document.querySelector("#app")!);
  await act(async () => { root.render(createElement(GlanceClient, { slug: "fixture-study", shortKey: "key" })); });
  await settle();

  // Two tabs only, and opening them leaves the stored view alone.
  assert.deepEqual([...document.querySelectorAll(".rail-button")].map((entry) => entry.getAttribute("title")), ["Saved views", "Semantic classes", "Statistics", "Proofread classes"]);
  assert.deepEqual(shownSegments(), ["9"]);
  assert.match(document.body.textContent ?? "", /5 objects/);

  // A class narrows the list; the report's layer is driven, largest first.
  await act(async () => { click(dom, button(/^Axon/)); });
  assert.deepEqual(shownSegments(), ["3", "2", "1"]);
  await act(async () => { (document.querySelector("input[name=results-order]:not(:checked)") as HTMLInputElement | null)?.click(); });
  assert.deepEqual(shownSegments(), ["1", "3", "2"]);   // long first: 500, 200, 20 um
  await act(async () => { (document.querySelector("input[name=results-order]:not(:checked)") as HTMLInputElement | null)?.click(); });
  assert.deepEqual(shownSegments(), ["3", "2", "1"]);

  // One class at a time: clicking the picked class keeps it; another class replaces it; All brings every class back.
  await act(async () => { click(dom, button(/^Axon/)); });
  assert.deepEqual(shownSegments(), ["3", "2", "1"]);
  await act(async () => { click(dom, button(/^Dendrite/)); });
  assert.deepEqual(shownSegments(), ["5", "4"]);
  assert.equal(document.querySelectorAll(".legend-row.active").length, 1);
  await act(async () => { click(dom, button(/^All classes/)); });
  assert.deepEqual(shownSegments(), ["5", "4", "3", "2", "1"]);
  assert.ok(document.querySelector(".results-all.active"));
  assert.match(document.body.textContent ?? "", /1–5 of 5/);

  // Statistics: a length bin keeps only objects in its range, and keeps the class filter.
  await act(async () => { click(dom, document.querySelector(".rail-button[title=Statistics]")!); });
  // Lengths 500, 20, 200 (axons), 30 and none (dendrites): 1-2-5 edges from 20 to 1000, so [20, 50) holds ids 2 and 4.
  const bars = [...document.querySelectorAll<HTMLButtonElement>(".histogram-figure")][0].querySelectorAll<HTMLButtonElement>(".histogram-bar");
  assert.ok(bars.length > 0 && bars.length <= 10);
  const bin = [...bars].find((bar) => (bar.getAttribute("title") ?? "").startsWith("20–50 "))!;
  assert.ok(bin, "Expected a 20–50 µm bar");
  await act(async () => { click(dom, bin); });
  assert.deepEqual(shownSegments(), ["4", "2"]);
  assert.match(document.body.textContent ?? "", /skeleton length 20–50 µm/);
  // The same class selector as on the classes tab: All plus every class, an empty class listed but not pickable.
  assert.deepEqual([...document.querySelectorAll(".class-list .legend-label")].map((entry) => entry.textContent), ["All classes", "Axon", "Dendrite", "Glia"]);
  assert.ok(button(/^Glia/).disabled);
  await act(async () => { click(dom, button(/^Dendrite/)); });
  assert.deepEqual(shownSegments(), ["4"]);
  await act(async () => { click(dom, button(/^All classes/)); });
  assert.deepEqual(shownSegments(), ["4", "2"]);
  // The bin still holds back on the classes tab, under a class filter.
  await act(async () => { click(dom, document.querySelector(".rail-button[title='Semantic classes']")!); });
  await act(async () => { click(dom, button(/^Axon/)); });
  assert.deepEqual(shownSegments(), ["2"]);
  await act(async () => { click(dom, button(/^clear$/)); });
  assert.deepEqual(shownSegments(), ["3", "2", "1"]);
  // Modules: the segment browser is the first module on every tab and names the walk; Semantic classes and Statistics
  // add the class selector; the proofreading tab keeps the browser above its class boxes, with the same walk (DW 2026-10-28).
  const modules = () => [...document.querySelectorAll(".panel-body .module")].map((entry) => entry.getAttribute("aria-label"));
  assert.deepEqual(modules(), ["Segments", "Class", "Composition"]);
  assert.match(document.querySelector(".browser-scope")?.textContent ?? "", /^Axon/);
  assert.match(document.querySelector(".browser .module-meta")?.textContent ?? "", /^3 objects/);
  assert.match(document.querySelector(".browser-range")?.textContent ?? "", /1–3 of 3/);
  await act(async () => { click(dom, document.querySelector(".rail-button[title=Statistics]")!); });
  assert.deepEqual(modules(), ["Segments", "Class", "Distributions", "Summary"]);
  await act(async () => { click(dom, document.querySelector(".rail-button[title='Proofread classes']")!); });
  assert.deepEqual(modules(), ["Segments", "Reassign classes"]);
  assert.match(document.querySelector(".browser-scope")?.textContent ?? "", /^Axon/);
  assert.ok(button(/Next/) && button(/Previous/));
  // A layout picked once holds for every batch, instead of the stored 4-panel view (DW 2026-10-28).
  const layoutOf = () => (JSON.parse(decodeURIComponent((document.querySelector("iframe")?.getAttribute("src") ?? "").split("#!")[1] ?? "{}")) as { layout?: string }).layout;
  const select = document.querySelector(".browser-layout select") as unknown as HTMLSelectElement;
  await act(async () => { select.value = "3d"; select.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
  assert.equal(layoutOf(), "3d");
  await act(async () => { click(dom, document.querySelector(".rail-button[title='Semantic classes']")!); });
  await act(async () => { click(dom, button(/^Dendrite/)); });
  assert.deepEqual(shownSegments(), ["5", "4"]);
  assert.equal(layoutOf(), "3d");
  await act(async () => { root.unmount(); });
});

test("class proofreading: pasted boxes move segments together, undo by pasting into the pipeline class", async () => {
  const { applyDrafts, findConflicts } = await import("../app/study/[slug]/glance/[key]/class-edit-panel");
  const { mergeEdits } = await import("../lib/edits");
  const withEmpty = { ...report, classes: [...report.classes, { id: "false_merge", label: "False merge", voxels: 0, volume_um3: 0, labels: 0, note: null, margin_label: null, segment_ids: [], segments: [] }] };
  assert.deepEqual(findConflicts({ axon: ["1", "4"], false_merge: ["4"] }), ["4"]);
  const first = applyDrafts(emptyReview(), withEmpty as never, { false_merge: ["4", "99"], axon: ["2"], dendrite: [] });
  assert.equal(first.moved, 1);
  assert.deepEqual(first.already, ["2"]);
  assert.deepEqual(first.unknown, ["99"]);
  let merged = mergeEdits(withEmpty as never, first.review.class_review);
  const byId = Object.fromEntries(merged.report.classes.map((entry) => [entry.id, entry]));
  assert.deepEqual(byId.false_merge.segments.map((segment) => segment.id), ["4"]);
  assert.equal(byId.false_merge.voxels, 4000);
  assert.equal(byId.dendrite.voxels, 5000);
  // Pasting 4 back into its pipeline class removes the edit.
  const back = applyDrafts(first.review, withEmpty as never, { dendrite: ["4"] });
  assert.deepEqual(back.review.class_review, {});
  merged = mergeEdits(withEmpty as never, back.review.class_review);
  assert.equal(merged.report.classes.find((entry) => entry.id === "false_merge")!.segments.length, 0);
});

test("crumbs: a volume-only entry is a pie share, not a class to browse or edit", async () => {
  const { volumeOnly } = await import("../app/study/[slug]/glance/[key]/results-panel");
  const crumbs = { id: "crumbs", label: "Crumbs (small or short)", voxels: 90000, volume_um3: 90, labels: null, note: "many small objects", margin_label: null, segment_ids: [], segments: [] };
  assert.equal(volumeOnly(crumbs), true);
  assert.equal(volumeOnly(report.classes[2]), false);   // an empty class (no volume) stays a class
  assert.equal(volumeOnly(report.classes[0]), false);
  const dom = new JSDOM("<!doctype html><html><body><div id=app></div></body></html>", { url: "https://mind.example/study/fixture-study/glance/key" });
  for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, MouseEvent: dom.window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true })) {
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
  const withCrumbs = { ...report, classes: [...report.classes, crumbs] };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "https://mind.example");
    if (url.pathname === "/api/studies/fixture-study") return Response.json(study);
    if (url.pathname === "/api/glances/key/report") return Response.json(withCrumbs);
    if (url.pathname === "/api/glances/key/review") return Response.json(emptyReview());
    throw new Error(`Unexpected fetch: ${url.pathname}`);
  }) as typeof fetch;
  const root = createRoot(document.querySelector("#app")!);
  await act(async () => { root.render(createElement(GlanceClient, { slug: "fixture-study", shortKey: "key" })); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  // Listed with its volume share, as a row that is not a button; the object count leaves it out.
  const row = document.querySelector(".legend-row.volume-only");
  assert.ok(row && row.tagName === "DIV");
  assert.match(row!.textContent ?? "", /Crumbs/);
  assert.ok(![...document.querySelectorAll("button")].some((entry) => /Crumbs/.test(entry.textContent ?? "")));
  assert.match(document.body.textContent ?? "", /5 objects/);
  await act(async () => { click(dom, row!); });
  assert.deepEqual(shownSegments(), ["9"]);   // nothing selected, the stored view stays
  // No box for it in the class proofreading tab.
  await act(async () => { click(dom, document.querySelector(".rail-button[title='Proofread classes']")!); });
  assert.ok(document.querySelector(".class-edit"));
  assert.ok(![...document.querySelectorAll(".class-edit-label")].some((entry) => /Crumbs/.test(entry.textContent ?? "")));
  await act(async () => { root.unmount(); });
});
