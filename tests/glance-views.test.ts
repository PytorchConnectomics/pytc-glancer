import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import GlanceClient from "../app/study/[slug]/glance/[key]/glance-client";

test("saved view deep link wins over tools=all and frames its resolved state", async () => {
 const dom = new JSDOM("<div id=app></div>", { url: "https://mind.example/study/study/glance/key?tools=all&view=class%3Aaxon" });
 for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, localStorage: dom.window.localStorage, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, MouseEvent: dom.window.MouseEvent })) Object.defineProperty(globalThis, name, { configurable: true, value });
 Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
 const state = { layers: [{ type: "segmentation", name: "seg", segments: ["1", "2"] }], layout: { type: "3d", orthographicProjection: true } };
 globalThis.fetch = async (input) => String(input).startsWith("/api/studies/") ? Response.json({ id: "s", slug: "study", title: "Study", archived_at: null, glances: [{ id: "g", short_key: "key", title: "Volume", state: JSON.stringify({ layers: [] }), url_base: "https://viewer.example", archived_at: null }] }) : Response.json({ views: [{ id: "class:axon", kind: "class", name: "Axon", caption: "all 2", state, shot: null, current: false }] });
 const root = createRoot(document.querySelector("#app")!); await act(async () => root.render(createElement(GlanceClient, { slug: "study", shortKey: "key" })));
 for (let i = 0; i < 5; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
 assert.equal(document.querySelector(".panel-heading")?.textContent, "Saved views");
 assert.equal(document.querySelector(".saved-view-choice")?.getAttribute("aria-pressed"), "true");
 assert.match(document.querySelector(".saved-view-choice")?.textContent ?? "", /Active/);
 const src = document.querySelector("iframe")?.getAttribute("src") ?? ""; assert.deepEqual(JSON.parse(decodeURIComponent(src.split("#!")[1])), state);
 await act(async () => root.unmount()); dom.window.close();
});

test("moving views normalizes positions with gaps and duplicates", async () => {
 const { default: ViewsPanel } = await import("../app/study/[slug]/glance/[key]/views-panel");
 const dom = new JSDOM("<div id=app></div>", { url: "https://mind.example/" });
 for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, MouseEvent: dom.window.MouseEvent })) Object.defineProperty(globalThis, name, { configurable: true, value });
 Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
 const views = [{ id: "a", name: "A", position: 2 }, { id: "b", name: "B", position: 5 }, { id: "c", name: "C", position: 5 }].map((x) => ({ ...x, kind: "user", caption: null, state: {}, current: false, shot: null }));
 globalThis.fetch = async (input, init) => {
   if (init?.method === "PATCH") { const id = String(input).split("/").pop(); views.find((v) => v.id === id)!.position = JSON.parse(String(init.body)).position; return Response.json({}); }
   return Response.json({ views: [...views].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id)) });
 };
 const root = createRoot(document.querySelector("#app")!); await act(async () => root.render(createElement(ViewsPanel, { shortKey: "key", requested: null, currentState: {}, active: null, onSelect: () => {}, readOnly: false })));
 for (let i = 0; i < 3; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
 const sections = document.querySelectorAll(".saved-view"); const moveUp = [...sections[2].querySelectorAll("button")].find((b) => b.textContent === "Move up")!;
 await act(async () => { moveUp.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); });
 for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
 assert.deepEqual([...views].sort((a, b) => a.position - b.position).map((v) => v.id), ["a", "c", "b"]);
 await act(async () => root.unmount()); dom.window.close();
});

test("adding and archiving a view updates the panel", async () => {
 const { default: ViewsPanel } = await import("../app/study/[slug]/glance/[key]/views-panel");
 const dom = new JSDOM("<div id=app></div>", { url: "https://mind.example/" });
 for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, MouseEvent: dom.window.MouseEvent })) Object.defineProperty(globalThis, name, { configurable: true, value });
 Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
 let views: any[] = []; const requests: Array<{ method: string; body: any }> = [];
 globalThis.fetch = async (_input, init) => {
   if (init?.method) {
     const body = JSON.parse(String(init.body)); requests.push({ method: init.method, body });
     if (init.method === "POST") views = [{ id: "v1", kind: "user", name: body.name, caption: body.caption, state: {}, current: false, shot: null, position: 0 }];
     if (init.method === "PATCH" && body.archived) views = [];
     return Response.json({});
   }
   return Response.json({ views });
 };
 const root = createRoot(document.querySelector("#app")!); await act(async () => root.render(createElement(ViewsPanel, { shortKey: "key", requested: null, currentState: {}, active: null, onSelect: () => {}, readOnly: false })));
 const settle = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); }; await settle();
 const name = document.querySelector<HTMLInputElement>('input[maxlength="80"]')!;
 const link = document.querySelector<HTMLTextAreaElement>("textarea")!;
 // React was imported before JSDOM, so its input-event feature detection cannot
 // see this document; invoke the installed change handlers as controlled input.
 const change = (element: Element, value: string) => (element as any)[Object.keys(element).find((key) => key.startsWith("__reactProps$"))!].onChange({ target: { value } });
 await act(async () => { change(name, "New view"); change(link, "https://viewer.example/#!state"); });
 await act(async () => { document.querySelector("form")!.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true })); }); await settle();
 assert.deepEqual(requests[0], { method: "POST", body: { name: "New view", caption: "", link: "https://viewer.example/#!state" } });
 assert.match(document.querySelector(".saved-view")!.textContent!, /New view/);
 await act(async () => { [...document.querySelectorAll("button")].find((button) => button.textContent === "Archive")!.click(); }); await settle();
 assert.deepEqual(requests[1], { method: "PATCH", body: { archived: true } }); assert.equal(document.querySelector(".saved-view"), null);
 await act(async () => root.unmount()); dom.window.close();
});
