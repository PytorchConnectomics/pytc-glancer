# scripts

Each script explains itself with `--help`. The ones that write take `--dry-run` where a preview is possible, and sign in with the passwords in the app's environment file (`--account` picks the workspace).

| Script | Use |
|---|---|
| `glance.py` | Add a view, ask about its segments, read the answers. Start here |
| `add_glances.py` | Pair images with segmentations in a bucket and add one glance per volume. Other scripts import its sign-in helpers |
| `add_precomputed_glances.py` | The same for public precomputed volumes |
| `add_seg_layer.py` | Add another segmentation to existing glances |
| `relink_glances.py` | Repoint layers after a bucket is reorganized |
| `sync_gcs.py` | Keep studies in step with a bucket |
| `make_error_report.py`, `push_report.py` | Turn pipeline analysis into a report, and upload it |
| `render_gallery.py`, `shoot_views.py` | Pictures for the gallery and saved views (need numpy, aiohttp and Chrome) |
| `sync_roadmaps.py` | Publish project roadmaps |
| `build_atlas.py` | Regenerate `public/atlas/` |
