/* A study folder is a "/"-separated path of names without spaces (the API turns
 * spaces into "_"), and its page is at that path: "liconn_confocal" lives at
 * /liconn_confocal, "liconn/ASLM" at /liconn/ASLM. */

export function folderHref(path: string) { return "/" + path.split("/").map(encodeURIComponent).join("/"); }

/** The folder path a page's catch-all segments name. */
export function pathFromSegments(segments: string[]) { return segments.map((part) => decodeURIComponent(part)).join("/"); }

export interface FolderView<T extends { folder: string | null }> {
  /** Whether any study is filed at or under this path. */
  exists: boolean;
  /** Studies filed exactly here. */
  studies: T[];
  /** Direct child folders: path, label (last name) and the number of studies at or under it. */
  children: { path: string; label: string; count: number }[];
}

/* What one folder page shows: the studies filed there and one card per child
 * folder. The home page is the folder "" (studies with no folder, and the
 * top-level folders). */
export function folderView<T extends { folder: string | null }>(studies: T[], path: string): FolderView<T> {
  const depth = path ? path.split("/").length : 0;
  let exists = !path;
  const here: T[] = [];
  const children = new Map<string, { path: string; label: string; count: number }>();
  for (const study of studies) {
    const parts = study.folder ? study.folder.split("/") : [];
    if (parts.length < depth || parts.slice(0, depth).join("/") !== path) continue;
    exists = true;
    if (parts.length === depth) { here.push(study); continue; }
    const child = parts.slice(0, depth + 1).join("/");
    const entry = children.get(child) ?? { path: child, label: parts[depth], count: 0 };
    entry.count += 1;
    children.set(child, entry);
  }
  return { exists, studies: here, children: [...children.values()] };
}
