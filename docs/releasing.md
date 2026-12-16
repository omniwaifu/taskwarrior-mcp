# Releasing

Releases are published by `.github/workflows/mcpb-release.yml`, not by hand.
The bundle is built and tested before the release exists, and the published
release carries that exact file.

## Steps

1. Bump `version` in `package.json` and `manifest.json`, then merge to `main`.
2. Tag the merged commit with a signed, annotated tag and push it:

   ```bash
   git tag -s v2.3.0 -m v2.3.0 <commit>
   git push origin v2.3.0
   ```

3. The workflow does the rest:
   - **Build job (read-only):** checks that the tag is signed and verified by
     GitHub, that its commit is on `main`, and that CI passed on `main` for that
     commit (it waits up to 20 minutes for CI). It checks the tag matches the
     package version, runs the full checks, builds the bundle, smoke-tests the
     packed file on Node 24 and 22, and records its SHA-256.
   - **Publish job (write, no checkout):** confirms the bundle digest and that
     the tag still points at the tested commit, creates a draft release with
     generated notes, uploads the bundle and a `.sha256` file without
     replacing anything, downloads them back to compare byte for byte, and
     only then publishes.
4. Edit the release notes afterwards if you want. Notes stay editable;
   assets do not.

Do not create or publish the release in the GitHub UI. The workflow refuses to
attach files to a release that is already published.

## When a run fails

Any failure before the last step leaves the release as a draft (or creates
none). Fix the cause, delete the draft, and run the workflow again from
**Actions → Build and Release MCPB Bundle → Run workflow** with the tag and
**publish** turned on. The workflow refuses a draft that already has assets,
a tag that moved after the build, and a tag whose commit is not on `main`.

## Rehearsal

Rehearse before turning on immutable releases:

1. Push a signed tag such as `v2.2.0-rehearsal.1` on the current `main` commit.
   The suffix keeps the tag push from triggering a release.
2. Run the workflow manually with that tag and **publish** left off. It stops
   at a verified draft marked as a pre-release.
3. Run it again with the same tag. It should refuse, because the draft
   already has assets.
4. Delete the draft and the rehearsal tag.

## Repository settings

The workflow does not control these. Review them separately:

- Turn on immutable releases once a rehearsal has passed.
- Add a tag ruleset for `v*` that limits who can create, move, or delete
  release tags, and review its bypass list.
- Admins and anyone with write access can still publish a release by hand.
