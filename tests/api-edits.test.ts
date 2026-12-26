import assert from "node:assert/strict";
import test from "node:test";
import { TestD1 } from "./d1";
import { DEFAULT_ACTOR } from "../lib/accounts";
import { handleApi, unpackBody } from "../lib/api";
import { parseConfig } from "../lib/config";
import { emptyReview } from "../lib/review";

const config = parseConfig({ PYTC_GLANCER_SOURCES: JSON.stringify([{ id: "test", label: "Test", bucket: "test-bucket", prefix: "", ngauth_base: "https://auth.example" }]) });
const state = { layers: [{ type: "image", source: "gs+ngauth+https://auth.example/test-bucket/sample.zarr" }] };
const segment = { id: "1", voxels: 10, volume_um3: 20 };
const pipeline = { dataset: "sample", total_voxels: 10, classes: [{ id: "glia", label: "Glia", voxels: 10, labels: 1, volume_um3: 20, segments: [segment] }, { id: "axon", label: "Axon", voxels: 0, labels: 0, volume_um3: 0, segments: [] }] };
const corrected = { ...pipeline, classes: [{ ...pipeline.classes[0], voxels: 0, labels: 0, volume_um3: 0, segments: [] }, { ...pipeline.classes[1], voxels: 10, labels: 1, volume_um3: 20, segments: [segment] }] };
function api(db: TestD1, route: string, method = "GET", body?: unknown, actor = DEFAULT_ACTOR) {
  return handleApi(new Request(`https://mind.example/api/glances/key/${route}`, { method, body: body === undefined ? undefined : JSON.stringify(body) }), db.db, config, actor);
}
async function ok(response: Promise<Response>, status = 200): Promise<any> { const result = await response, body = await result.json(); assert.equal(result.status, status, JSON.stringify(body)); return body; }
async function fixture() { const db = new TestD1().seed(state); await ok(api(db, "report", "PUT", corrected)); return db; }

test("merged GET, raw GET and ingest summary preserve review bytes", async () => {
  const db = await fixture(), review = emptyReview();
  review.class_review["1"] = { verdict: "reject", class: "axon", to: null, at: 1 };
  await ok(api(db, "review", "PUT", review));
  const before = db.sqlite.prepare("SELECT body FROM glance_reviews").get()!.body;
  assert.equal((await ok(api(db, "report"))).total_voxels, 0);
  const raw = await ok(api(db, "report?raw=1")); assert.equal(raw.total_voxels, 10); assert.equal(raw.merged, undefined);
  const result = await ok(api(db, "report?source=ingest", "PUT", pipeline));
  assert.equal(result.edits.applied, 1);
  assert.equal(db.sqlite.prepare("SELECT body FROM glance_reviews").get()!.body, before);
  db.sqlite.exec("UPDATE glance_reviews SET body='broken'");
  const unreadable = await ok(api(db, "report")); assert.ok(unreadable.edits_error); assert.equal(unreadable.total_voxels, 10);
});
test("API caps inactive ids while preserving the full count", async () => {
  const db = await fixture(), review = emptyReview();
  for (let i = 2; i < 603; i++) review.class_review[String(i)] = { verdict: "reject", class: "glia", to: null, at: 1 };
  await ok(api(db, "review", "PUT", review));
  const result = await ok(api(db, "report"));
  assert.equal(result.edits.inactive_total, 601);
  assert.equal(result.edits.inactive.length, 500);
});

