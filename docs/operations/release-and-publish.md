---
title: Release and publish
owner: JSisques
sources:
  - .github/workflows/publish.yml
  - .github/workflows/release-please.yml
  - release-please-config.json
verified: ece3709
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
4. The release triggers `publish.yml`, which runs `pnpm check` and publishes with OIDC. To repeat it, run the workflow by hand with the tag.

Pull requests are squashed, so their title is the commit that release-please reads. Mark a breaking change in the title with `!`, for example `feat(cqrs)!: ...`. While the version is `0.x` it bumps the minor version.

## Verify

The `publish` run is green and `npm view @jsisques/nestjs-kit version` prints the new version.
