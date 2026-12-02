import assert from "node:assert/strict";
import test from "node:test";
import { centroidPosition } from "../lib/position";

test("a centroid follows the state's x, y, z dimension order", () => {
  // morgan2020 LGN: x, y at 4 nm, z at 30 nm; centroid z 96, y 120.32, x 201.216 um.
  const dims = { x: [4e-9, "m"], y: [4e-9, "m"], z: [3e-8, "m"] } as Record<string, [number, string]>;
  const got = centroidPosition(dims, [96, 120.32, 201.216]);
  assert.ok(got);
  assert.deepEqual(got.map((v) => Math.round(v)), [50304, 30080, 3200]);
});

test("a z, y, x ordered state keeps z, y, x", () => {
  const dims = { z: [3e-8, "m"], y: [8e-9, "m"], x: [8e-9, "m"] } as Record<string, [number, string]>;
  assert.deepEqual(centroidPosition(dims, [3, 8, 16])!.map((v) => Math.round(v)), [100, 1000, 2000]);
});

test("an extra dimension keeps its current coordinate, and a missing axis gives no position", () => {
  const dims = { x: [1e-9, "m"], y: [1e-9, "m"], z: [1e-9, "m"], t: [1, "s"] } as Record<string, [number, string]>;
  assert.deepEqual(centroidPosition(dims, [1, 2, 3], [0, 0, 0, 7])!.map((v) => Math.round(v)), [3000, 2000, 1000, 7]);
  assert.equal(centroidPosition(dims, [1, 2, 3]), null);
  assert.equal(centroidPosition({ z: [1e-9, "m"] }, [1, 2, 3]), null);
  assert.equal(centroidPosition(dims, null), null);
});
