---
title: Release and publish
owner: JSisques
sources:
  - .github/workflows/publish.yml
  - .github/workflows/release-please.yml
  - release-please-config.json
  - renovate.json
verified: c477b6d
status: current
---

# Release and publish

Versioning and publishing are separate steps, as in ddd-kit: release-please creates the GitHub release, and `publish.yml` ships its tag to npm.

## One-time setup

Both steps need the owner's accounts:

1. Add the repository secret `RELEASE_PLEASE_TOKEN`: a fine-grained token for this repository with write access to contents, issues and pull requests. Until it exists, the `release-please` workflow fails. A release created with the default `GITHUB_TOKEN` would not trigger `publish.yml`.
2. Configure the npm trusted publisher of `@jsisques/nestjs-kit` for the repository `JSisques/nestjs-kit` and the workflow `publish.yml`. If npm only offers this for a package that already exists, publish `0.1.0` by hand first: in a clean clone at its tag, run `pnpm install --frozen-lockfile`, `pnpm check` and `npm publish --access public`. `publish.yml` skips a version that is already on npm.

## Release

1. Every push to `main` runs `release-please.yml`. It opens or updates a release pull request once there is a commit that changes the version: `feat`, `fix`, `perf` or a breaking change.
2. If the tables of `/mikro-orm` or `/typeorm` changed, it is a breaking change. Just before merging, add the SQL that it needs to the notes in the body of the release pull request, which become those of the release. A later push to `main` writes that body again.
3. Merging that pull request creates the tag and the GitHub release.
4. The release triggers `publish.yml`, which runs `pnpm check` and publishes with OIDC. To repeat it, run the workflow by hand with the tag. If the fault is in `publish.yml`, merge the fix into `main` first and run it from `main`: rerunning the failed run uses the old file.

Pull requests are squashed, so their title is the commit that release-please reads. Mark a breaking change in the title with `!`, for example `feat(cqrs)!: ...`. While the version is `0.x` it bumps the minor version.

## Dependency updates

Renovate opens a pull request for each update, on Mondays, once its version is three days old. Who merges it depends on the update:

| Update | Who merges it |
|---|---|
| Minor or patch version of a package | Renovate, when CI passes |
| Lock file maintenance | Renovate, when CI passes. It does not wait three days: these updates have no release date |
| Major version | A person |
| Anything in `.github/workflows/`: actions and the version of Node.js | A person |

With three update pull requests open, Renovate opens no more of those that wait for a person. The ones it merges itself have no such limit.

`publish.yml` can publish to npm, so read the changes of an action before merging its update. Actions are pinned to a commit, with the full version in a comment that Renovate needs to update them. A new action needs both.

`publish.yml` uses the npm that comes with its exact version of Node.js. Trusted publishing needs npm 11.5.1 or later.

The `check` job of `ci.yml` uses the same version of Node.js as `publish.yml`, so the pull request finds a version that breaks the install, the tests or the build. Only a release runs `npm publish`. Change both together.

## Verify

The `publish` run is green and `npm view @jsisques/nestjs-kit version` prints the new version.
