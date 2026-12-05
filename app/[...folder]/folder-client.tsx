"use client";

import AccountBadge from "../account-badge";
import StudiesClient from "../studies-client";

export default function FolderClient({ folder }: { folder: string }) {
  return <main className="shell">
    <header className="topbar">
      <a className="brand-lockup" href="/">
        <span className="brand-mark" role="img" aria-label="PyTorch Connectomics" />
        <span><span className="brand-name">pytc_glancer</span><span className="brand-context">PyTorch Connectomics</span></span>
      </a>
      <a className="back-link" href="/">← All studies</a>
      <AccountBadge />
    </header>
    <StudiesClient folder={folder} />
  </main>;
}
