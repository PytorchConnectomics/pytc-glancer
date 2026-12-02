/* A report's centroid is in microns, z, y, x. Neuroglancer's `position` counts
 * voxels of the state's own dimensions, one entry per dimension in the order
 * the state lists them -- often x, y, z, not z, y, x. Each entry is matched to
 * its axis by name; a dimension the centroid does not name (a time or channel
 * axis) keeps the state's current coordinate. */
const AXIS = { z: 0, y: 1, x: 2 } as const;

export function centroidPosition(
  dimensions: Record<string, [number, string]> | undefined,
  centroid: readonly [number, number, number] | null | undefined,
  current?: readonly number[] | null
): number[] | null {
  if (!centroid || !dimensions) return null;
  const names = Object.keys(dimensions);
  if (!["z", "y", "x"].every((axis) => names.includes(axis))) return null;
  const position: number[] = [];
  for (const [index, name] of names.entries()) {
    const scale = dimensions[name]?.[0];
    if (name in AXIS) {
      if (typeof scale !== "number" || !scale) return null;
      position.push((centroid[AXIS[name as keyof typeof AXIS]] * 1e-6) / scale);
    } else {
      const kept = current?.[index];
      if (typeof kept !== "number") return null;
      position.push(kept);
    }
  }
  return position;
}
