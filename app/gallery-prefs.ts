export type Mode = "views" | "objects" | "table";
export type Prefs = { v: 2; mode: Mode; hidden: string[]; removed: string[]; per_class: number; size: number };
export const defaults = (): Prefs => ({ v: 2, mode: "views", hidden: [], removed: [], per_class: 20, size: 160 });
export function readPrefs(key: string): Prefs {
  try {
    const value = JSON.parse(localStorage.getItem(key) || "null");
    if (value?.v !== 2 || !Array.isArray(value.hidden) || !Array.isArray(value.removed)) return defaults();
    return { v: 2, mode: ["views", "objects", "table"].includes(value.mode) ? value.mode : "views", hidden: value.hidden.filter((x: unknown) => typeof x === "string"), removed: value.removed.filter((x: unknown) => typeof x === "string"), per_class: [5, 10, 20, 50].includes(value.per_class) ? value.per_class : 20, size: [120, 160, 220].includes(value.size) ? value.size : 160 };
  } catch { return defaults(); }
}
export function parseHash(): { mode: Mode | null; key: string | null } {
  const parts = window.location.hash.split("/");
  if (parts[0] !== "#gallery") return { mode: null, key: null };
  const mode = ["views", "objects", "table"].includes(parts[1]) ? parts[1] as Mode : null;
  try { return { mode, key: decodeURIComponent(parts[mode ? 2 : 1] || "") || null }; } catch { return { mode, key: null }; }
}
