# Releasing

Releases are drafted by `.github/workflows/mcpb-release.yml`. The bundle is
built and tested before the release exists, and the draft carries that exact
file. A signed stable version tag push publishes the draft only after those
checks pass. Manual workflow runs always stop at a verified draft, even when
the input is a stable version tag.

## Steps

1. Bump `version` in `package.json` and `manifest.json`, then merge to `main`.
2. Tag the merged commit with a signed, annotated tag and push it:

   ```bash
   git tag -s v2.3.0 -m v2.3.0 <commit>
   git push origin v2.3.0
   ```

3. The workflow runs two jobs:
   - **Build (read-only):** checks that the tag is signed and verified by
     GitHub, that its commit is on `main`, and that CI passed on `main` for that
     commit (it waits up to 20 minutes for CI). It checks the tag matches the
     package version, runs the full checks, builds the bundle, smoke-tests the
     packed file on Node 24 and 22, and records its SHA-256.
   - **Draft (write, no checkout):** confirms the bundle digest and that the tag
     still points at the tested commit, creates a draft release with generated
     notes, uploads the bundle and a `.sha256` file without replacing anything,
     then downloads them back and compares them byte for byte.
4. For a stable tag push, the same job rechecks the tag, draft and assets,
   then publishes that draft. For a manual run, review the draft in GitHub
   and publish it yourself if it is a real release. Never publish a rehearsal.

Do not create or publish the release in the GitHub UI before the workflow has
run. The workflow refuses to attach files to a release that is already
published.

## When a run fails

A failure leaves the release as a draft, or creates none. Fix the cause, delete
the draft, and run the workflow again from **Actions → Build and Release MCPB
Bundle → Run workflow** with the tag. The workflow refuses a draft that already
has assets, a tag that moved after the build, and a tag whose commit is not on
`main`.

## Rehearsal

Run this once after the workflow is on `main`. Manual runs only work for
workflows on the default branch, and the rehearsal tag's suffix keeps a tag
push from starting a run.

1. Tag the already-green `v2.2.0` commit and push the tag:

   ```bash
   git tag -s v2.2.0-rehearsal.1 -m v2.2.0-rehearsal.1 v2.2.0^{commit}
   git push origin v2.2.0-rehearsal.1
   ```

2. Run the workflow manually with tag `v2.2.0-rehearsal.1`. It should end with
   a verified draft marked as a pre-release, holding
   `taskwarrior-mcp-v2.2.0-rehearsal.1.mcpb` and its `.sha256` file.
3. Check the bytes yourself: the digest in the build job's log, the `.sha256`
   file, and `sha256sum` of the downloaded draft asset should all match.
4. Run the workflow again with the same tag, and also re-run the draft job of
   the first run. Both should fail at the draft step, because the draft already
   has assets, and the draft should be unchanged.
5. Delete the rehearsal draft and the tag
   (`git push origin :refs/tags/v2.2.0-rehearsal.1`).
## Repository settings

The workflow does not control these. Review them separately:

- Enable immutable releases before using automatic publishing. Drafts can
  still take assets; publishing locks the tag and assets.
- Add a tag ruleset for `v*` that limits who can create, move, or delete
  release tags, and review its bypass list.
- Admins and anyone with write access can still publish a release by hand.
