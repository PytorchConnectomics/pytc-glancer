import { scaleBar, segmentViewerState, type GalleryManifest } from "../lib/gallery";
import { buildSlices } from "./study/[slug]/glance/[key]/chart";
import { count, percent, useRevisionImage, type Entry } from "./gallery-common";

type GalleryClass = GalleryManifest["classes"][number];
type GalleryTile = GalleryClass["tiles"][number];

export function colours(manifest: GalleryManifest) {
  const slices = buildSlices(manifest.classes.map((item) => ({ id: item.id, label: item.label, value: item.voxels, members: [item] })));
  const result = new Map<string, string>();
  for (const slice of slices) for (const member of slice.members) result.set(member.id, slice.color);
  return result;
}
function metadata(tile: GalleryTile) {
  return `Segment ${tile.id} · ${tile.volume_um3 === null ? "volume unavailable" : `${tile.volume_um3.toLocaleString(undefined, { maximumFractionDigits: 2 })} µm³`} · ${tile.length_um === null ? "length unavailable" : `${tile.length_um.toLocaleString(undefined, { maximumFractionDigits: 2 })} µm long`} · ${tile.quality.replaceAll("_", " ")}`;
}

export function Column({ entry, item, colour, limit, cache, refresh }: {
  entry: Entry; item: GalleryClass; colour: string; limit: number;
  cache: React.MutableRefObject<Map<string, string>>;
  refresh: () => Promise<Entry[]>;
}) {
  const manifest = entry.gallery!;
  const key = `${entry.glance.key}/${item.id}/${manifest.revision}`;
  const url = `/api/glances/${encodeURIComponent(entry.glance.key)}/gallery/sheets/${encodeURIComponent(item.id)}?rev=${encodeURIComponent(manifest.revision)}`;
  const { ref, sheet } = useRevisionImage(url, key, cache, refresh);

  let state: Record<string, unknown> = {};
  try { state = typeof entry.glance.state === "string" ? JSON.parse(entry.glance.state) : entry.glance.state; } catch { /* keep link usable without a parsed state */ }
  return <section className="gallery-column" ref={ref} aria-label={item.label}>
    <header><h3><span className="gallery-swatch" style={{ background: colour }} />{item.label}</h3>
      <strong>{count(item.objects)} objects</strong>
      <p>{percent(item.voxels, manifest.total_voxels)} of segmented volume · {percent(item.objects, manifest.total_objects)} of objects</p>
      <p>Showing {Math.min(limit, item.tiles_rendered)} of {count(item.objects)}{entry.stale ? " · as rendered" : ""}</p>
    </header>
    <div className="gallery-tiles">{item.tiles.slice(0, limit).map((tile) => {
      const description = metadata(tile);
      const bar = scaleBar(tile.um_per_px, manifest.tile_px);
      const view = segmentViewerState(state, manifest.segmentation, tile.id, tile.centroid_um);
      const href = `${entry.glance.url_base}#!${encodeURIComponent(JSON.stringify(view))}`;
      const imageStyle = sheet.status === "ready" && tile.mesh ? {
        backgroundImage: `url("${sheet.url}")`,
        backgroundSize: `${manifest.columns * 100}% ${item.rows * 100}%`,
        backgroundPosition: `${manifest.columns > 1 ? (tile.index % manifest.columns) * 100 / (manifest.columns - 1) : 0}% ${item.rows > 1 ? Math.floor(tile.index / manifest.columns) * 100 / (item.rows - 1) : 0}%`
      } : undefined;
      return <div className="gallery-tile" key={tile.id}>
        <a className={`gallery-picture ${sheet.status}`} href={href} target="_blank" rel="noopener noreferrer" aria-label={description} title={description} style={imageStyle}>
          {(!tile.mesh || sheet.status === "error") && <span className="gallery-placeholder">{tile.mesh ? "Image unavailable" : "Mesh unavailable"}<br />{tile.id}</span>}
          {bar && tile.mesh && sheet.status === "ready" && <span className="gallery-scale" style={{ width: `${bar.px / manifest.tile_px * 100}%` }}>{bar.label}</span>}
          <span className={`gallery-quality ${tile.quality}`} aria-hidden="true" />
        </a>
        <div className="gallery-caption"><span title={description}>{tile.id}</span><button type="button" onClick={() => void navigator.clipboard?.writeText(tile.id)} aria-label={`Copy id ${tile.id}`}>Copy id</button></div>
      </div>;
    })}</div>
  </section>;
}
