# pytc_glancer

Named, permanent Neuroglancer links, grouped into studies, with proofreading of segment classes beside the viewer. [GOAL.md](GOAL.md) says what belongs here and what does not.

The app stores only link states, reports and verdicts, in Cloudflare D1. Neuroglancer reads image data straight from its host.

## Ask a person about segments

This is how rswarm, or any script, gets a visual inspection done:

```sh
scripts/glance.py add my-study state.json --title "Check merges"      # prints the key and the page
scripts/glance.py ask KEY items.json --question "Is this two cells?" --choices "Merged,One cell,Can't tell"
scripts/glance.py answers KEY                                         # JSON; exit code 3 while questions are open
```

`items.json` lists segment ids, or `{"id": "123", "centroid_um": [z, y, x]}`. Send the page to the person. It opens on the question, flies to each segment and takes answers from the number keys. Answers save as they are given, so either side can stop and resume.

`GLANCER_URL`, `GLANCER_ENV` and `GLANCER_ACCOUNT` select the server, its credential file and the account.

## Run

Needs Node.js 22.13 or newer.

```sh
npm install
npx wrangler d1 migrations apply pytc-glancer-local --local --config wrangler.jsonc --persist-to .wrangler/state
npm run build
PYTC_GLANCER_ENV_FILE="$PWD/.dev.vars" PORT=3100 npm run serve     # 127.0.0.1 only
npm test
```

`STATE_DIR` moves the database out of the checkout. A schema change is a new numbered SQL file in `drizzle/`. The local database file is named after `database_id` in `wrangler.jsonc`, so changing that id opens an empty one.

| Variable | Meaning |
|---|---|
| `PYTC_GLANCER_ACCOUNTS` | `[{"id","label","password"}]`. Each account sees only its own studies. With `"open": true`, anyone can view the account at `/<id>` without the password, but not change it; `/<id>?next=/study/…` links to one page. Unset, with no `PYTC_GLANCER_PASSWORD`, the server is open |
| `PYTC_GLANCER_PASSWORD` | Older single-account form |
| `PYTC_GLANCER_VIEWER_ORIGINS` | Viewers a link may use, and the sites allowed to read `/ng/` states. Default `https://neuroglancer-demo.appspot.com` |
| `PYTC_GLANCER_PUBLIC_STATE` | `false` puts `/ng/<key>` behind sign-in. By default anyone holding a key can read that state, which shared links need |
| `PYTC_GLANCER_SOURCES` | Buckets whose published reports the server may read: `[{"id","label","bucket","prefix","ngauth_base"}]` |
| `GCS_SA_KEY` | Read-only service account for those buckets. Without it, only public objects are readable |
| `PYTC_GLANCER_TLDRAW_LICENSE_KEY` | Needed by the roadmap canvas on a public host |

For public use, put a TLS proxy such as a Cloudflare tunnel in front.

## API

Sign in with `POST /__login` (form fields `account`, `password`) and keep the cookie.

| Route | Use |
|---|---|
| `GET, POST /api/studies`, `GET, PATCH /api/studies/<slug or id>` | List, create, read with glances, rename, file in a folder, archive |
| `POST /api/glances`, `PATCH /api/glances/<key>` | Create from `study_id` and `url`; change `title`, `state`, `position`, `archived` |
| `GET, PUT /api/glances/<key>/report` | What to proofread. `?raw=1` leaves out the person's edits |
| `GET, PUT /api/glances/<key>/review` | The person's verdicts |
| `GET .../versions`, `POST .../restore` | History, and going back to a point in it |
| `GET /ng/<key>` | The state itself, for Neuroglancer |

Nothing is ever deleted: archiving hides, and a shared link keeps working.

## Reports

[scripts/error_report.example.json](scripts/error_report.example.json) is a complete example. Only each class's `label` and `voxels` are required.

| Field | Meaning |
|---|---|
| `classes[].id`, `.label`, `.voxels`, `.volume_um3`, `.labels`, `.note` | A class and its totals |
| `classes[].segments[]` | `id`, and optionally `centroid_um` as `[z, y, x]`, `voxels`, `volume_um3`, `radius_um`, `length_um`, `margin`, `quality` |
| `classes[].segment_ids` | Bare ids, when there are no records |
| `segmentation` | Name of the layer the ids belong to. Default: the first segmentation layer |
| `notes`, `choices` | A question, and the ids of the classes that answer it |
| `figures[]` | `path`, `label`, `caption` of images published beside a bucket report |

Write segment ids as strings: they are 64-bit, and JSON numbers lose digits. A report uploaded to the app wins over one published at `<prefix>/<dataset>_nogt_eval/error_report.json`. Replacing a report never touches the verdicts.

A glance opens on its results. Add `?tools=all` to the page address for details, quality control, history, saved state and figures.

## Credits

The atlas outlines are from the Allen Reference Atlas, Mouse Brain, Allen Institute for Brain Science (atlas.brain-map.org), used under the Allen Institute Terms of Use. `scripts/build_atlas.py` regenerates them.
