---
name: GitHub Release Workflow Publishing
description: Constraints when publishing QuickProp mobile release workflow changes through the connected GitHub integration.
---

GitHub Actions workflow files require the repository `workflow` permission. The GitHub connection can read and dispatch existing workflows and push ordinary source changes, but workflow-file pushes are rejected without that permission. Reauthorizing may still leave native git pushes denied.

**Why:** GitHub rejected a workflow-file push because the OAuth grant lacked `workflow`; reconnecting did not change the result, and a separate source-control connection was also rejected when updating or adding a release workflow. The contents API was unavailable as an alternative.

**How to apply:** Before planning a release workflow change, verify that the GitHub connection can update workflow files. If a push is rejected, do not retry through multiple connections. If safe, move CI wiring into a package/test command; otherwise stop and report that a maintainer must grant the GitHub app workflow permission or perform the workflow change in GitHub. Do not ask for credentials.

## Android native build progress

Do not infer a stalled Android build from an unchanged GitHub run timestamp or a long-running Gradle step.

**Why:** A cold native build successfully took about 29 minutes while compiling multiple ABIs. An earlier attempt was interrupted unnecessarily because step-level status hid ongoing CMake work. Downloadable job logs became available after the job ended.

**How to apply:** Allow cold native compilation to finish. If a signed release artifact has already uploaded, optional debug APK work can be cancelled deliberately, but verify the artifact and signing steps first. A cancelled run's uploaded artifact remains usable by the separate submission workflow.

## Android version and track bookkeeping

Persist the highest submitted Android version code as the source baseline after a successful submission; the CI increment only affects its temporary checkout.
The latest confirmed Android Internal release is versionCode 40; the successful build workflow persisted versionCode 40 to the release branch.

**Why:** Reusing a stale baseline generates a version code Google Play has already consumed. Uploading a bundle to Internal also consumes its code; moving it to Production requires promotion rather than uploading it again.

**How to apply:** Check the highest used Play version before building. For a new bundle intended directly for Production, prevent the automatic Internal upload, then use the manual submission workflow with that build's artifact. Never cancel native compilation merely to change tracks.

## Expo native module alignment

Keep any Expo native modules manually copied into the mobile app pinned to the versions declared by the app and lockfile; older overrides can pass prebuild and fail R8 against the newer Expo Modules Core.

**Why:** A release build using older copied authentication modules failed minification with missing Kotlin type-provider classes after the app moved to Expo SDK 58.

**How to apply:** Whenever the Expo SDK changes, update or remove the workflow's manual module-install step in the same change and validate through R8.

## Manual workflow dispatch source

GitHub manual dispatch runs use the workflow definition on the repository's default branch, even when the selected run ref is a release branch. Keep required build and submit jobs on the default branch, or dispatch a dedicated submit workflow there with the release run ID and intended track.

**Why:** A release-branch workflow definition included a submit job that was absent from the default-branch definition; the build artifact was produced, but the release run did not schedule that branch-only job. The dedicated submit workflow ran when dispatched from the default branch.

**How to apply:** After building, confirm the signed AAB artifact exists, then dispatch the default-branch submit workflow with its exact run ID and track. Verify the upload job result before recording the version code as submitted.

## Workflow dispatch through the Replit GitHub proxy

When `gh workflow run` fails with `malformed version:` on the Replit GitHub Enterprise proxy, dispatch the existing workflow through the GitHub REST workflow-dispatch endpoint using `gh api`.

**Why:** The CLI dispatch command failed before creating a run, while the REST dispatch request succeeded with HTTP 204.

**How to apply:** Use the REST endpoint for the workflow ID with a JSON body containing the target ref and declared inputs; do not repeatedly retry the CLI command.

## Monitoring release runs through the Replit proxy

Use `gh api --hostname github.replit.internal` to monitor Actions runs instead of relying on `gh run watch`.

**Why:** `gh run watch` queried the public GitHub API, hit its unauthenticated rate limit, and exited while the actual release workflow kept running.

**How to apply:** Query the run and its jobs through the Replit hostname; treat a watcher failure separately from the workflow's status.