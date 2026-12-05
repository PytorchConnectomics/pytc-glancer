import assert from "node:assert/strict";
import { test } from "node:test";
import { folderHref, folderView, pathFromSegments } from "../lib/folders";

const studies = [
  { id: "a", folder: null }, { id: "b", folder: "liconn_confocal" }, { id: "c", folder: "liconn_confocal" },
  { id: "d", folder: "liconn/ASLM" }, { id: "e", folder: "liconn" }, { id: "f", folder: "EM" },
];

test("the home page shows unfiled studies and one card per top-level folder", () => {
  const view = folderView(studies, "");
  assert.deepEqual(view.studies.map((s) => s.id), ["a"]);
  assert.deepEqual(view.children.map((c) => [c.path, c.count]), [["liconn_confocal", 2], ["liconn", 2], ["EM", 1]]);
});

test("a folder page shows its own studies and its child folders, not its parent's", () => {
  const view = folderView(studies, "liconn");
  assert.equal(view.exists, true);
  assert.deepEqual(view.studies.map((s) => s.id), ["e"]);
  assert.deepEqual(view.children.map((c) => [c.path, c.label, c.count]), [["liconn/ASLM", "ASLM", 1]]);
  assert.equal(folderView(studies, "liconn_c").exists, false);
});

test("a folder's URL is its path", () => {
  assert.equal(folderHref("liconn/ASLM"), "/liconn/ASLM");
  assert.equal(pathFromSegments(["liconn_confocal"]), "liconn_confocal");
  assert.equal(pathFromSegments(["a%20b"]), "a b");
});
