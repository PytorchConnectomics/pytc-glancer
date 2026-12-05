import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import GalleryClient from "../app/gallery-client";
import { viewColumns } from "../app/gallery-views";

const frame = { segmentation: "seg", current: true, stats: { total_voxels: 100, total_objects: 25, classes: [{ id: "axon", label: "Axon", objects: 20, voxels: 40, volume_um3: 2 }] } };
const entry = { study: { slug: "study", title: "Study", folder: "folder" }, glance: { key: "first", title: "First", url_base: "https://viewer.example/", state: "{}" }, gallery: null, stale: false, frame, views: [{ id: "class:axon", class_id: "axon", name: "Axon", caption: "20 largest", shot: { revision: "rev", missing_meshes: ["1", "2"] }, current: true }] };
const provisional = { ...entry, glance: { ...entry.glance, key: "second", title: "Second" }, frame: null, views: [{ id: "class:glia", name: "Glia", caption: "pipeline", provisional: true, shot: null, current: false }] };
async function settle() { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); }
function click(label: string) { const button = [...document.querySelectorAll("button")].find((item) => item.textContent?.trim() === label); assert.ok(button, `button ${label}`); button.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); }
function setup(hash = "#gallery") { const dom = new JSDOM("<div id=app></div>", { url: `https://mind.example/${hash}` }); for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, history: dom.window.history, localStorage: dom.window.localStorage, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, MouseEvent: dom.window.MouseEvent })) Object.defineProperty(globalThis, name, { configurable: true, value }); Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true }); globalThis.fetch = async (input) => String(input) === "/api/session" ? Response.json({ id: "account", label: "Account" }) : Response.json({ entries: [entry, provisional] }); return dom; }

test("all rows, provisional pending columns and missing mesh captions", async () => {
 const dom = setup(); const root = createRoot(document.querySelector("#app")!); await act(async () => root.render(createElement(GalleryClient))); await settle();
 assert.equal(document.querySelectorAll(".gallery-row").length, 2);
 // One shared header in the fixed structure order; every row has a cell per column, blank where the volume lacks the class.
 assert.deepEqual([...document.querySelectorAll(".gallery-grid-label")].map((e) => e.textContent), ["Axon", "Dendrite", "Neuron with soma", "Glia", "Blood vessel"]);
 for (const row of document.querySelectorAll(".gallery-row")) assert.equal(row.querySelectorAll(".gallery-cell").length, 5);
 assert.equal(document.querySelectorAll(".gallery-row")[0].querySelectorAll(".gallery-cell.blank").length, 4);
 // No text on the image cells; what they show is in the tooltip.
 const shot = document.querySelector<HTMLAnchorElement>(".gallery-shot")!;
 assert.equal(shot.textContent, ""); assert.match(shot.title, /2 of 20 have no mesh/); assert.match(shot.title, /40\.0% of volume/);
 assert.equal(shot.getAttribute("href"), "/study/study/glance/first?view=class%3Aaxon");
 const pending = document.querySelectorAll(".gallery-row")[1].querySelector<HTMLAnchorElement>(".gallery-shot.pending")!;
 assert.match(pending.title, /pipeline/); assert.match(pending.title, /Screenshot pending — run shoot_views.py/);
 // Catch-all classes get no column.
 assert.ok(!viewColumns([{ ...entry, views: [...entry.views, { id: "class:unclassified", name: "Unclassified", caption: null, shot: null, current: false }, { id: "class:crumbs", name: "Crumbs", caption: null, shot: null, current: false }, { id: "class:false_merge", name: "False merge", caption: null, shot: null, current: false }] } as any]).some((c) => ["unclassified", "crumbs", "false_merge"].includes(c.id)));
 // The first header explains the pie's grey slice.
 assert.match(document.querySelector(".gallery-grid-corner")!.textContent!, /Crumbs & other/);
 // The first column carries the composition pie.
 assert.ok(document.querySelectorAll(".gallery-row")[0].querySelector(".gallery-grid-first svg.gallery-pie"));
 await act(async () => { click("Hide"); }); assert.equal(document.querySelectorAll(".gallery-row")[0].querySelector("img"), null);
 await act(async () => { click("Remove"); }); assert.match(document.body.textContent!, /Removed \(1\)/); await act(async () => { click("Restore"); }); assert.equal(document.querySelectorAll(".gallery-row").length, 2);
 assert.ok(localStorage.getItem("pytc-glancer.gallery.account")); await act(async () => root.unmount()); dom.window.close();
});

test("table mode compares and sorts classes; fragment chooses a mode", async () => {
 const dom = setup("#gallery/table"); const root = createRoot(document.querySelector("#app")!); await act(async () => root.render(createElement(GalleryClient))); await settle();
 assert.match(document.body.textContent!, /40\.0%/); assert.match(document.body.textContent!, /20 objects/); await act(async () => click("Axon")); assert.ok(document.querySelector("table"));
 const select = document.querySelector("select")!; await act(async () => { select.value = "count"; select.dispatchEvent(new window.Event("change", { bubbles: true })); }); assert.match(document.body.textContent!, /20/);
 await act(async () => click("Views")); assert.equal(window.location.hash, "#gallery/views"); await act(async () => root.unmount()); dom.window.close();
});

test("preferences survive remount; old deep links temporarily reveal removed rows", async () => {
 const dom = setup(); let root = createRoot(document.querySelector("#app")!); await act(async () => root.render(createElement(GalleryClient))); await settle(); await act(async () => click("Remove")); await act(async () => root.unmount());
 window.history.replaceState(null, "", "#gallery"); root = createRoot(document.querySelector("#app")!); await act(async () => root.render(createElement(GalleryClient))); await settle(); assert.equal(document.querySelectorAll(".gallery-row").length, 1); assert.match(document.body.textContent!, /Removed \(1\)/);
 await act(async () => { window.location.hash = "#gallery/first"; window.dispatchEvent(new window.HashChangeEvent("hashchange")); }); assert.equal(document.querySelectorAll(".gallery-row").length, 2); assert.match(localStorage.getItem("pytc-glancer.gallery.account")!, /first/);
 await act(async () => root.unmount()); dom.window.close();
});

test("a stale screenshot revision refreshes the index and loads the replacement", async () => {
 const dom = setup(); let reads = 0; const requests: string[] = [];
 Object.defineProperty(globalThis, "Image", { configurable: true, value: class { src = ""; async decode() {} } });
 const oldCreate = URL.createObjectURL; const oldRevoke = URL.revokeObjectURL; URL.createObjectURL = () => "blob:shot"; URL.revokeObjectURL = () => {};
 globalThis.fetch = async (input) => {
   const url = String(input); if (url === "/api/session") return Response.json({ id: "account", label: "Account" });
   if (url === "/api/gallery") { reads++; return Response.json({ entries: [{ ...entry, views: [{ ...entry.views[0], shot: { revision: reads === 1 ? "old" : "new", missing_meshes: [] } }] }] }); }
   requests.push(url); return url.endsWith("rev=old") ? new Response("", { status: 409 }) : new Response("image");
 };
 const root = createRoot(document.querySelector("#app")!); await act(async () => root.render(createElement(GalleryClient))); await settle(); await settle();
 assert.equal(reads, 2); assert.ok(requests.some((x) => x.endsWith("rev=old"))); assert.ok(requests.some((x) => x.endsWith("rev=new"))); assert.equal(document.querySelector(".gallery-shot img")?.getAttribute("src"), "blob:shot");
 await act(async () => root.unmount()); URL.createObjectURL = oldCreate; URL.revokeObjectURL = oldRevoke; dom.window.close();
});

test("table volume navigation reveals and scrolls to its row", async () => {
 const dom = setup("#gallery/table"); const calls: string[] = [];
 Object.defineProperty(dom.window.HTMLElement.prototype, "scrollIntoView", { configurable: true, value() { calls.push(this.id); } });
 const root = createRoot(document.querySelector("#app")!); await act(async () => root.render(createElement(GalleryClient))); await settle();
 await act(async () => click("First")); assert.equal(window.location.hash, "#gallery/views/first"); assert.ok(calls.includes("gallery-first"));
 await act(async () => root.unmount()); dom.window.close();
});

test("corrupt or blocked storage falls back to usable defaults", async () => {
 const dom = setup(); localStorage.setItem("pytc-glancer.gallery.account", "{broken");
 let root = createRoot(document.querySelector("#app")!); await act(async () => root.render(createElement(GalleryClient))); await settle();
 assert.equal(document.querySelectorAll(".gallery-row").length, 2); await act(async () => root.unmount());
 const get = dom.window.Storage.prototype.getItem; const set = dom.window.Storage.prototype.setItem;
 dom.window.Storage.prototype.getItem = () => { throw new Error("blocked"); }; dom.window.Storage.prototype.setItem = () => { throw new Error("blocked"); };
 try {
   root = createRoot(document.querySelector("#app")!); await act(async () => root.render(createElement(GalleryClient))); await settle();
   await act(async () => click("Hide")); assert.equal(document.querySelectorAll(".gallery-row")[0].querySelector(".gallery-columns"), null);
   await act(async () => root.unmount());
 } finally { dom.window.Storage.prototype.getItem = get; dom.window.Storage.prototype.setItem = set; dom.window.close(); }
});

test("gallery preferences are isolated between accounts", async () => {
 const dom = setup(); let account = "first";
 globalThis.fetch = async (input) => String(input) === "/api/session" ? Response.json({ id: account, label: account }) : Response.json({ entries: [entry, provisional] });
 let root = createRoot(document.querySelector("#app")!); await act(async () => root.render(createElement(GalleryClient))); await settle();
 await act(async () => click("Remove")); await act(async () => root.unmount());
 account = "second"; root = createRoot(document.querySelector("#app")!); await act(async () => root.render(createElement(GalleryClient))); await settle();
 assert.equal(document.querySelectorAll(".gallery-row").length, 2); assert.match(localStorage.getItem("pytc-glancer.gallery.first")!, /first/);
 assert.doesNotMatch(localStorage.getItem("pytc-glancer.gallery.second")!, /"removed":\["first"\]/);
 await act(async () => root.unmount()); dom.window.close();
});
