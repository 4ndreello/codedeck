# Project board: autonomous run report

Autonomous mode was turned on by the user after the third verification round, with the instruction to merge once CI passes. This report covers the run from that point.

## Done

- Branch: [feat/project-board](https://github.com/4ndreello/codedeck/tree/feat/project-board)
- Commit: [e9634d1006cd70b3c7f04a575a8e49e91640b9eb](https://github.com/4ndreello/codedeck/commit/e9634d1006cd70b3c7f04a575a8e49e91640b9eb)
- Pull request: [4ndreello/codedeck#168](https://github.com/4ndreello/codedeck/pull/168)

Work in this run:

- Closed the 12 gaps of verification round 3 (5 commits): `run --card` with a malformed id fails with `CARD_NOT_FOUND`; tests added for `INVALID_EDIT` at the handler, an HTTP 500 on the page, the author of every write command, revision 0, a relative missing `--project`, author and time in the page's lists, and `add --spec-file` unreadable.
- Ran a fourth independent verification: 57 of 57 requirements with evidence, no code deviation, 103 faults injected, 86 caught. Verdict FAIL on 15 uncaught faults in 8 places where a test was missing around correct code.
- Closed those 8 test gaps (3 commits). The worker reports all 15 faults now caught and no source change.
- Merged main twice (#165, #167, then #166) and resolved four conflicts by keeping both sides.
- Moved the board page into the redesigned console shell and added Board to the sidebar.
- Removed the duplication SonarCloud rejected by sharing test setup and the CLI error reporter.
- Opened the pull request and pushed. Full suite after the last change: 184 files, 2677 tests, 0 failed. Board page checked in a browser against an isolated data directory: columns, card detail, revisions and log render, no console error.

## Assumptions I made

1. A write that would change nothing succeeds silently, also on an archived card or under the archive guard. Two spec rules asked for opposite outcomes. Recorded in the spec's Assumptions table as unconfirmed.
2. SonarCloud counts as part of "CI passing".
3. Board sits after Runs in the sidebar, with the flow icon.
4. Conflicts with #166 are resolved by keeping both features whole; no behaviour of harness tiers was changed.
5. `src/cli/commands/claims.ts` now uses the shared error reporter. Its output is unchanged and its tests pass.
6. The fetch and push used HTTPS with the signed-in `gh` credential because SSH failed without an askpass program. No git configuration was changed.
7. The contract of `/codedeck:autonomous` was read from `plugin/commands/autonomous.md`, because the command cannot be loaded in this session.

## Deferred / waiting for you

- The rows marked unconfirmed in the spec's Assumptions table. The ones that change behaviour most: archiving is refused while a linked session is live; a session cannot be moved to another card; a `dead` session does not block archiving; assumption 1 above.
- Three points the spec does not state, found by the verifier: whether the page's error line clears after a good refresh (today it does not); what the detail pane shows after switching project (today it keeps the selected card); whether "exactly as written" binds the plain output of `board show` or only `--json`.
- The installed copy of the spec skill at `~/.claude/skills/codedeck` ships a `lessons.py` that empties `.specs/LESSONS.md` and `.specs/lessons.json`. It was never run again in this work and was not changed.
- Push and merge were done on the user's explicit instruction, not as an autonomous decision.

## Blocked / failed

- The spec-driven flow is not closed: the last verifier verdict on file is FAIL, the 8 gaps were fixed after it and no fifth verification ran, because the flow allows three fix-and-verify rounds. `validate_state.py` was not run.
- First CI run: SonarCloud failed on duplication. Fixed in this run; the result of the next CI run is not known at the time this report was written.

## Not covered

- `codedeck run --card` against a real harness. It is covered through the daemon with the driver stubbed.
- `scripts/pty-gate.sh` locally; CI runs it.
- `claude plugin validate --strict plugin/` fails on this machine on `plugin/hooks/register.tsx`, a file this work does not touch. It passes in CI.
- The design document still describes the page under the old top bar.

## After the merge

Written after the autonomous run, at the user's request.

- Pull request 168 was squash-merged with its four checks green.
- A fifth independent verification found no code defect and 5 test gaps. Four test commits closed them, and the spec now states that an empty revision reads as the empty string and only a card with no revision has no spec.
- A sixth verification, by a different model, again found no code defect and 5 new test gaps: an empty spec in the plain CLI output, CRLF and Unicode kept in spec text, the full revision list through the API, a project path ending in whitespace, a session with no role, and spec whitespace on the page. They are listed in `validation.md` and are not fixed.
- The user stopped the fix-and-verify loop there. The last verdict on file is FAIL and the flow ends without a formal PASS. Rounds 3 to 6 found no code that violates the spec.
