# Windows releases

Each push to `main`, including a merged pull request, queues one [Windows release](workflows/windows-release.yml) for that push's final commit. A push to `dev` or a pull request alone does not publish anything.

The Windows x64 runner installs the locked dependencies, typechecks the workspace, runs the real desktop smoke test and builds lie. The build job has read-only repository access. A separate job verifies the checksums and publishes the following assets to GitHub Releases with auto-generated notes:

- `lie.Setup.<version>.exe` is the NSIS installer.
- `lie.<version>.exe` is the portable app.
- `SHA256SUMS.txt` lists both SHA-256 digests.

The workflow does not sign the executables. It never commits generated files or writes the generated version back to `main`.

## Choose a version

After `v0.1.0`, the next successful release is `v0.1.1`. To set a higher version, change `version` in `apps/workstation/package.json` before merging. The workflow uses that value if it exceeds the highest stable `vX.Y.Z` tag. Otherwise it increments the tag's patch number.

## Recover from a failed run

Check the failed step under **Actions → Release Windows desktop**. Before rerunning a failed publish job, check for a partial draft under **Releases**. Rerun the entire workflow after resolving any draft conflict. A commit with an existing stable version tag skips packaging and publishing. Never move a published tag to another commit.
