import FolderClient from "./folder-client";
import { pathFromSegments } from "../../lib/folders";

/* A study folder's own page: /liconn_confocal, /liconn/ASLM. Fixed routes
 * (/study/..., /api/..., /ng/...) take precedence over this catch-all. */
export default async function FolderPage({ params }: { params: Promise<{ folder: string[] }> }) {
  const { folder } = await params;
  return <FolderClient folder={pathFromSegments(folder)} />;
}
