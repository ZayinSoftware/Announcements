# Announcements

> [!WARNING]
> **Announcements is a pre-release module for Ekklesia, under active development.** It has no release yet. Do not install it for real use.
>
> **Security issues:** please report them privately; see [SECURITY.md](SECURITY.md). Do not open public issues for vulnerabilities.

Announcements for a church: write one, choose when it shows, and publish it.

This repository is a standalone, independently versioned [Ekklesia](https://github.com/ZayinSoftware/Ekklesia)
module package.

- Module id: `announcements`
- Package: `@ekklesia/announcements`
- Manifest version: 10, with the Module Database ABI v1 (`database: { abi: 1 }`)

## Status

The Dashboard page is here: write an announcement with a live preview, add a picture, choose its days,
publish it, change it, take it down and put it back. Work is saved as it is typed, and there are three
permissions (read, write, publish).

Where [Signage](https://github.com/ZayinSoftware/Signage) is installed, it can show the current
announcements on screens: their words and the QR code of their link. Their pictures come next.

- `src/shared` holds what an announcement is and the rules for it, used by the server and the browser alike.
- `src/schema` and `drizzle` hold its tables and their migrations.
- `src/server` holds the API, what each request may change, and the pictures in storage.
- `src/server/signage.ts` answers Signage when it asks what is next on a screen.
- `src/slide` draws an announcement the way a screen shows it, and `src/contributions/signage-slide` is that
  drawing as Signage puts it on a screen, with its fonts.
- `src/ui` holds the page in the Dashboard.
- [`docs/architecture/decisions`](docs/architecture/decisions/README.md) says why it works this way.

## Commands

You need **Node.js** in the range `engines.node` declares (`.node-version` names the version CI uses)
and **pnpm** at the version `packageManager` pins, through Corepack.

```bash
pnpm install --frozen-lockfile
pnpm lint        # Biome, with this repository's biome.json
pnpm typecheck   # the server and browser projects
pnpm test        # Vitest, with a real PostgreSQL inside the test process (PGlite)
pnpm build       # tsc, then the module UI build of every declared artifact
pnpm validate    # after build: the built module and its migrations, as Ekklesia reads them
pnpm verify      # all five, in that order
pnpm package     # after a commit: the Module Package and its checksum, in build/module-package/
```

CI runs exactly these, from a clean checkout, as two checks: `verify` and `package`. The package is for
Linux on x86-64 with glibc, and has to be built on it.

## Rules the host enforces

The [module development guide](https://github.com/ZayinSoftware/Ekklesia/blob/main/docs/module-development/README.md)
is the authority, and the template's
[README](https://github.com/ZayinSoftware/Ekklesia-Module-Template#rules-the-host-enforces) lists what a
new module trips over. Ekklesia refuses a package whose files disagree about its id or version;
`tests/identity.test.ts` checks that here. Change the version with `pnpm version:set <version>`.

## What is not here yet

- **An integration job.** The tests run the module's own SQL on PostgreSQL, over one connection and without
  Ekklesia around it. The page is tested in happy-dom, which draws nothing. They say nothing about how it
  looks, an installation, or two people saving at the same moment. Signage's `ci/integration.sh` is the worked example.
- **A release workflow.** Signage's `Release Signage` workflow is the worked example. It also publishes the
  source of the picture library's native code, which this module needs too.

## License

`AGPL-3.0-or-later`, the license of Ekklesia and of official Ekklesia modules. `LICENSE` holds its text,
and the packager copies it into the package.
