# Packaging and public distribution

Sightline 0.2.1 targets DSH `0.1.1-rc.2` and `0.2.2-rc.5`. The latter requires Node 24.9 or newer. The manifest lists both exact host versions and their matching Cordis and DSH peer versions.

## Package surfaces

The package declares two DSH faces:

- `dsh.bundle.patch = ./cordis.patch.yml` — installs the Host plugin row into a profile;
- `dsh.client.platform = web` — exposes `./client` as the browser module for the same enabled package.

The bundle patch inserts the package root as `dsh-sightline`. The root exports ordinary Cordis `name`, `inject`, and `apply` fields, while `./client` registers a keyed `tool.call.toolview` for the `sightline` wire tool.

The Web view consumes the tool result's replayable `presentationMeta`. Sightline sets that metadata to the same canonical `SightlineReport` returned as the tool value, so the visual panel does not parse the model-facing Markdown or run a second comparison path.

## Primary public installation path

Download [the 0.2.1 tarball](https://github.com/Charlie-Wang-03/dsh-sightline/releases/download/v0.2.1/dsh-sightline-0.2.1.tgz) and [SHA256SUMS](https://github.com/Charlie-Wang-03/dsh-sightline/releases/download/v0.2.1/SHA256SUMS) to the same directory. Follow the platform-specific checksum instructions in the [installation guide](../README.md#install), then run:

```sh
dsh plugin --profile web add ./dsh-sightline-0.2.1.tgz
dsh web
```

The release tarball includes the compiled host plugin, browser client, DSH bundle patch, both README files, packaging notes and MIT license. Users can install it without a build step.

The first npm release shipped on 2026-08-24 with both README files. CI checks for both entries in the tarball.

## Local validation

Install dependencies, build, and test the source checkout:

```sh
pnpm install --frozen-lockfile
pnpm run check
```

For a release build, start with a fresh checkout of the release commit using Git's stored line endings (`git clone -c core.autocrlf=false`), the pinned pnpm version and the frozen lockfile. Keep generated archives in the ignored `.artifacts` directory:

```sh
mkdir .artifacts
pnpm pack --pack-destination .artifacts
```

Inspect the tarball before publication. The intended package surface is deliberately small:

```text
package.json
LICENSE
README.md
README.zh-CN.md
client.js
cordis.patch.yml
docs/PACKAGING.md
docs/DSH_HOST_TOOL.md
docs/COMPATIBILITY.md
dist/src/**
```

`tests/`, development documentation, repository workflows, and local artifacts are not runtime package requirements.

## Install a packed artifact into an isolated profile

For a locally built tarball:

```sh
dsh plugin --profile web add ./dsh-sightline-0.2.1.tgz
dsh --profile web --dump-config
```

Run these commands with `DSH_HOME` pointing to a fresh directory for an isolated check. The resulting profile should list `dsh-sightline` after the base and Web bundles and the dumped configuration should contain the `sightline` plugin row. Use an npm-installed DSH CLI or a hoisted installation for this check. With DSH 0.1.1-rc.2 on Windows, a pnpm dlx installation also failed to start an empty Web profile because the loader could not resolve its host dependencies.

Repository CI performs the same conceptual flow in an isolated `DSH_HOME`, then resolves both `dsh-sightline` and `dsh-sightline/client` from the installed profile. Development-checkout imports are not accepted as a substitute for this clean-profile gate.

### Host peer dependency notice

Both tested Web profiles can report missing peers while installing a local tarball. The peer declarations describe the Cordis, filesystem and tools APIs Sightline supports. These imports are type-only. At runtime Sightline uses the services supplied by the active host and registers a tool definition directly.

To check your installation, run `dsh --profile web --dump-config`, confirm the `sightline` row, then run `dsh web` and ask it to compare two directories with Sightline. A rendered report confirms that the tool and panel loaded. A host compatibility rejection is a separate installation failure. Check the reported DSH version against the supported versions above.

## Git installs and build permission

The package retains a `prepare` build for source/git installs because the current DSH plugin documentation requires TypeScript git dependencies to build after checkout.

pnpm 10+ may require the user to explicitly allow a git dependency's build script before installation can run it. That permission executes package code on the user's machine and must not be treated as routine or hidden.

For that reason, direct GitHub installation is a development/fallback path, not the primary v0.1 onboarding path. Users who intentionally install from Git should inspect and pin the exact source revision they trust.

## npm release policy

Public npm publication must satisfy all of the following:

1. `package.json` contains public repository metadata, `license: MIT`, and `publishConfig.access: public`.
2. The committed dependency lockfile is current and CI uses a frozen install.
3. `pnpm run check` passes from the release commit.
4. `pnpm pack` produces the expected prebuilt artifact and no sensitive/unnecessary files.
5. Clean-profile installation succeeds from that packed artifact.
6. The release commit has passed the repository's security/history/privacy gates.
7. The npm package name and maintainer publishing authority are verified immediately before first publication.

Trusted publishing with npm provenance is preferred once the npm package and publisher relationship are configured. Do not add a long-lived npm token to repository files.

No npm publication is implied merely by merging release-readiness changes.
