# Runs as the home of the console

Design reference: https://claude.ai/artifact/3BwW6xD4cjH1gRfK89PNsE

Supersedes, in `web-console-redesign/spec.md`, the story "Now shows what needs me", the Now destination of the shell and criteria 1, 2 and 8 of "Runs shows a run".

## Problem

Now went unused. On Runs a run with many workers buried the active ones among the finished ones, the selected worker showed below the whole list, and the selection was lost because the id of a directory group changed with its first worker.

## Acceptance criteria

1. The sidebar SHALL list Runs, Review, Usage and Setup. `/` SHALL answer 303 to `/runs`.
2. A run grouped by directory SHALL keep the same `runId` on every listing. IF the `run` of the link is unknown THEN the page SHALL follow its `session`, and only when that is unknown too select another run and say so.
3. The list SHALL group runs as Needs you, Running, Finished today and Older. A run needs the user when a worker asks a question, or when the run stopped with a failed or interrupted worker. Changes to review alone do not put a run there.
4. Finished runs with the same name SHALL share one row with their count, which opens on them.
5. Workers that are active, ask, failed or were interrupted SHALL show as a tree; the others SHALL fold under "Show N finished", with the count to review. The fold SHALL be open when no worker is left above it, and the user's choice SHALL be in the link as `finished`.
6. The selected worker SHALL show beside the workers, and below them under 1180 px.
7. A poll SHALL rebuild only the part of the page whose content changed.
8. Role and harness SHALL show on a worker's row only when they differ between the workers of the run.
9. `/api/now` stays as the source of the needs; no page polls it.
10. The search box of `web-console-redesign/spec.md` (Runs, criterion 10) SHALL filter every group, Needs you included.
