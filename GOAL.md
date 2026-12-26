# Goal

**Keep Neuroglancer links organized, and let a person proofread segment classes on top of them, with as little code as that takes.**

Two kinds of user share it. People open saved views and proofread. Agents (rswarm) put a question in front of a person and read the answer.

## Where it came from

| 2026 | What happened | Role now |
|---|---|---|
| 09-04 | mindglancer starts as a bare-minimum custom neuroglass.io: Studies holding Glances, which are named, permanent Neuroglancer links | **Core 1: links** |
| 09-07 | A page per glance, with Neuroglancer beside a tool panel | Core |
| 09-14 to 09-24 | Step through a report's segments and correct their classes; the pipeline's report and the person's edits stay apart | **Core 2: proofreading** |
| 09-22 | One workspace per account | Core |
| 09-25 | Open-sourced as pytc_glancer | |
| 09-07 to 12-05 | Atlas, composition, quality control, history, folders, roadmaps, gallery, saved views | Parked |
| 12-26 | Agents can ask and read answers; saved OME-Zarr path import and one-off migration code removed | Core 2, for agents |

## Parked views

The atlas, roadmaps, gallery, saved views, quality control, composition and history stay (DW, 2026-12-26: "keep all views. will explore them later"). Fix them when they break. Don't extend them until DW has tried them and asks. On 2026-12-25 production held 49 glances, 1 report and 1 roadmap, and no galleries, saved views or human verdicts.

## Not this app's job

- What Neuroglancer already does: layer controls, shaders, camera, drawing.
- Computing or converting data. Pipelines write reports; this app shows them.
- Repairing splits and merges. Ask about them here, and repair them elsewhere.
- Carrying image data. The browser reads it straight from its host.

## Before adding anything

1. Which core job does it make faster, and who asked for it?
2. Would a question with the right answers (`scripts/glance.py ask`), or a plain link, already do it?
3. What can be removed in the same change?
