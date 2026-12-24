# Third-Party Licenses

Locus Engine depends on a minimal set of open-source packages (2 runtime dependencies and 4 development dependencies). All direct dependencies are permissively licensed and compatible with this repository's split license ([LICENSE](./LICENSE) / [LICENSE-ASSETS](./LICENSE-ASSETS)).

## Runtime Dependencies (`engine/package.json`)

| Package | Resolved Version | License | Homepage / Repository |
|---|---:|---|---|
| `@sinclair/typebox` | `0.34.52` | `MIT` | https://github.com/sinclairzx81/sinclair-typebox |
| `ajv` | `8.20.0` | `MIT` | https://ajv.js.org |

## Development Dependencies (`engine/package.json`)

| Package | Resolved Version | License | Homepage / Repository |
|---|---:|---|---|
| `@types/node` | `24.19.5` | `MIT` | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/node |
| `prettier` | `3.10.3` | `MIT` | https://prettier.io |
| `typescript` | `5.9.3` | `Apache-2.0` | https://www.typescriptlang.org/ |
| `vitest` | `4.1.12` | `MIT` | https://vitest.dev |

## Runtime Platform

- **Node.js 24.x** (MIT License) — built-in `node:sqlite`, `node:http`, `node:crypto`, and native TypeScript type stripping.

> For the full transitive dependency tree and exact resolved versions, see `engine/package-lock.json`.
