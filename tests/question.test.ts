import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import GlanceClient from "../app/study/[slug]/glance/[key]/glance-client";
import { DEFAULT_ACTOR } from "../lib/accounts";
import { handleApi } from "../lib/api";
import { parseConfig } from "../lib/config";
import { TestD1 } from "./d1";

/* The whole loop on one database: an agent adds a view and asks, a person answers on the page, the agent reads it. */
test("an agent's question is answered on the page and read back", async () => {
  const db = new TestD1(7).seed({ layers: [] });
  const api = (path: string, init?: RequestInit) => handleApi(new Request(new URL(path, "http://127.0.0.1"), init), db.db, parseConfig({}), DEFAULT_ACTOR);
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const answer = await api(request.url!, { method: request.method, body: chunks.length ? Buffer.concat(chunks).toString() : undefined });
    response.writeHead(answer.status, { "Content-Type": "application/json" }).end(await answer.text());
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const env = { ...process.env, GLANCER_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, GLANCER_ENV: "/nonexistent" };
  const cli = (...args: string[]) => new Promise<{ code: number; out: any; err: string }>((resolve) =>
    execFile("python3", ["scripts/glance.py", ...args], { env }, (error, out, err) => resolve({ code: Number(error?.code ?? 0), out: out ? JSON.parse(out) : null, err })));

  const dir = mkdtempSync(join(tmpdir(), "glance-"));
  const view = join(dir, "view.json"), items = join(dir, "items.json");
  // Neither layer is in a configured bucket: a question must not need one.
  writeFileSync(view, JSON.stringify({
    dimensions: { x: [1e-8, "m"], y: [1e-8, "m"], z: [4e-8, "m"] }, position: [0, 0, 0],
    layers: [{ type: "image", name: "em", source: "precomputed://https://elsewhere.example/em" }, { type: "segmentation", name: "seg", source: "precomputed://gs://any/seg" }] }));
  writeFileSync(items, JSON.stringify([{ id: "18446744073709551615", centroid_um: [4, 2, 1] }, "7"]));

  const added = await cli("add", "study", view, "--title", "Check merges");
  assert.equal(added.code, 0, added.err);
  const key = added.out.key;
  assert.deepEqual([(await cli("add", "study", view, "--title", "Check merges")).out.key, added.out.updated], [key, false]);
  const ask = ["ask", key, items, "--question", "Is this two cells?", "--choices", "Merged,One cell"];
  assert.deepEqual((await cli(...ask)).out.choices, ["merged", "one_cell"]);
  assert.match((await cli(...ask)).err, /already carries a report/);
  assert.equal((await cli("answers", key)).code, 3);

  const dom = new JSDOM("<!doctype html><html><body><div id=app></div></body></html>", { url: `https://mind.example/study/study/glance/${key}` });
  for (const name of ["window", "document", "navigator", "HTMLElement", "Event", "MouseEvent", "localStorage"]) Object.defineProperty(globalThis, name, { configurable: true, value: name === "window" ? dom.window : (dom.window as any)[name] });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { configurable: true, value: true });
  const nodeFetch = globalThis.fetch;
  globalThis.fetch = ((input: string, init?: RequestInit) => api(input, init)) as typeof fetch;
  const root = createRoot(document.querySelector("#app")!);
  const settle = async () => { for (let turn = 0; turn < 8; turn += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); }); };
  const press = async (keyName: string) => { await act(async () => { document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: keyName, bubbles: true })); }); await settle(); };
  const shown = () => JSON.parse(decodeURIComponent(document.querySelector("iframe")!.getAttribute("src")!.split("#!")[1]));
  await act(async () => { root.render(createElement(GlanceClient, { slug: "study", shortKey: key })); });
  await settle();

  const frame = document.querySelector("iframe");
  assert.match(document.querySelector(".question-text")?.textContent ?? "", /two cells/);
  assert.deepEqual([shown().layers[1].segments, shown().position], [["18446744073709551615"], [100, 200, 100]]);
  await press("1");
  assert.deepEqual(shown().layers[1].segments, ["7"], "answering moves on to the next segment");
  assert.notEqual(document.querySelector("iframe"), frame, "a live viewer can drop a move, so each view gets its own frame");
  const partial = await cli("answers", key);
  assert.deepEqual([partial.code, partial.out.open, partial.out.answers[0].id, partial.out.answers[0].answer], [3, 1, "18446744073709551615", "merged"]);
  await press("2");
  const done = await cli("answers", key);
  assert.deepEqual([done.code, done.out.open, done.out.answers.map((entry: any) => entry.answer).sort()], [0, 0, ["merged", "one_cell"]]);

  await act(async () => { root.unmount(); });
  globalThis.fetch = nodeFetch; server.close(); dom.window.close();
});

test("a question may only offer classes the report has", async () => {
  const db = new TestD1(7).seed({ layers: [] });
  const body = JSON.stringify({ classes: [{ id: "a", label: "A", voxels: 0 }], choices: ["b"] });
  const response = await handleApi(new Request("https://mind.example/api/glances/key/report", { method: "PUT", body }), db.db, parseConfig({}), DEFAULT_ACTOR);
  assert.equal(response.status, 422);
  assert.match((await response.json() as { detail: string }).detail, /choices/);
});
