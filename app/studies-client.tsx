"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { readJson as responseJson } from "../lib/read-response";
import { folderHref, folderView } from "../lib/folders";

interface Study { id: string; title: string; slug: string; description: string | null; folder: string | null; archived_at: number | null; created_at: number; updated_at: number; glance_count: number; }

function when(value: number) { return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(value); }

// Numeric collation, so 22x sorts before 108x and expid82 before expid108.
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function StudyCard({ study }: { study: Study }) {
  return <a className="study-card" href={`/study/${study.slug}`}>
    <div className="card-top"><span className="count">{study.glance_count} {study.glance_count === 1 ? "glance" : "glances"}</span>{study.archived_at && <span className="badge">Archived</span>}</div>
    <h2>{study.title}</h2><p>{study.description || "No description"}</p>
    <dl className="timestamps"><div><dt>Created</dt><dd>{when(study.created_at)}</dd></div><div><dt>Updated</dt><dd>{when(study.updated_at)}</dd></div></dl>
  </a>;
}

function FolderCard({ path, label, count }: { path: string; label: string; count: number }) {
  return <a className="study-card folder-card" href={folderHref(path)}>
    <div className="card-top"><span className="badge">Folder</span><span className="count">{count} {count === 1 ? "study" : "studies"}</span></div>
    <h2>{label}</h2><p>{path}</p>
  </a>;
}

/* One folder's page: the studies filed in it and a card per child folder, which
 * opens that folder on its own page (lib/folders.ts). The home page is the
 * folder "". */
export default function StudiesClient({ folder = "" }: { folder?: string }) {
  const [studies, setStudies] = useState<Study[]>([]);
  const [archived, setArchived] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);

  async function load(showArchived = archived) {
    setLoading(true); setError("");
    try { setStudies(await responseJson<Study[]>(await fetch(`/api/studies${showArchived ? "?include_archived=1" : ""}`, { cache: "no-store" }))); }
    catch (value) { setError(value instanceof Error ? value.message : String(value)); }
    finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, []);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setFormError("");
    // Capture the element synchronously: React clears event.currentTarget once
    // dispatch ends, so touching it after an await throws on null.
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    try {
      const study = await responseJson<Study>(await fetch("/api/studies", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: form.get("title"), description: form.get("description"), folder: form.get("folder") }) }));
      dialog.current?.close(); formElement.reset();
      window.location.href = `/study/${study.slug}`;
    } catch (value) { setFormError(value instanceof Error ? value.message : String(value)); }
  }

  const view = folderView(studies, folder);
  // Folder names offered in the create dialog: every path in use.
  const paths = [...new Set(studies.map((study) => study.folder).filter((value): value is string => !!value))].sort((x, y) => collator.compare(x, y));
  const children = view.children.sort((x, y) => collator.compare(x.label, y.label));
  const here = folder ? view.studies.sort((x, y) => collator.compare(x.title, y.title)) : view.studies;
  const crumbs = folder ? folder.split("/").map((part, i, all) => ({ label: part, path: all.slice(0, i + 1).join("/") })) : [];

  // The page shell owns the topbar and the tab strip; this is the Studies tab's
  // own body, rendered into it.
  return <>
    <section className="page-heading"><div><p className="eyebrow">{folder ? <><a href="/">Studies</a>{crumbs.slice(0, -1).map((crumb) => <span key={crumb.path}> / <a href={folderHref(crumb.path)}>{crumb.label}</a></span>)} /</> : "Workspace"}</p><h1>{folder ? (crumbs.at(-1)?.label ?? folder) : "Studies"}</h1></div><button className="primary" type="button" onClick={() => dialog.current?.showModal()}>New study</button></section>
    <div className="toolbar"><label className="switch"><input type="checkbox" checked={archived} onChange={(event) => { setArchived(event.target.checked); void load(event.target.checked); }} /> <span>Show archived</span></label><span>{folder ? here.length : studies.length} {(folder ? here.length : studies.length) === 1 ? "study" : "studies"}</span></div>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {loading ? <div className="empty-panel"><p>Loading studies…</p></div> : children.length || here.length ? <>
      {children.length > 0 && <section className="study-grid" aria-label="Folders">{children.map((child) => <FolderCard {...child} key={child.path} />)}</section>}
      {here.length > 0 && <section className="study-grid" aria-label="Studies">{here.map((study) => <StudyCard study={study} key={study.id} />)}</section>}
    </> : folder ? <div className="empty-panel"><p>No studies in this folder.</p><span><a href="/">Back to all studies</a></span></div> : <div className="empty-panel"><p>No studies yet.</p><span>Create a study to collect related Neuroglancer views.</span></div>}
    <dialog ref={dialog} className="dialog"><form method="dialog" className="dialog-close"><button aria-label="Close dialog">×</button></form><form onSubmit={create} className="form-stack"><div><p className="eyebrow">New record</p><h2>Create study</h2></div><label>Title<input name="title" maxLength={200} required autoFocus /></label><label>Folder<input name="folder" maxLength={200} list="study-folders" defaultValue={folder} placeholder="Top level; nest with /, e.g. liconn_ASLM" /></label><datalist id="study-folders">{paths.map((path) => <option value={path} key={path} />)}</datalist><label>Description<textarea name="description" maxLength={2000} rows={4} /></label>{formError && <p className="inline-error" role="alert">{formError}</p>}<button className="primary" type="submit">Create study</button></form></dialog>
  </>;
}
