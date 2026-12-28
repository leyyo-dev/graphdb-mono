# Contributing

Leyyo monorepo of graph databases (the leyyo `mon` rules). The base package `@leyyo/graphdb` lives
in `workspaces/base`; every driver is `@leyyo/graphdb-{role}` in `workspaces/{role}`. The root
`workspaces` field lists them in build order. The design and its decisions are in
`docs/design.md`, the later phases in `docs/todo.md` of leyyo/common-mono; `workspaces.md` lists the drivers. The
developer tools (version, commit, publish, banner) come from the global leyyo CLI
(`npm i -g @leyyo/cli-runner`); nothing a CI runs needs it.

## Dependencies

- `@leyyo/core` comes from the registry (leyyo/common-mono publishes it). It is a peer dependency
  of every package, and a dev dependency for its own tests.
- `@leyyo/graphdb` is a peer dependency of every driver, linked with `"*"` as a dev dependency.
- The library of a driver is installed by that driver only, loaded with `await import(...)` when
  a connection opens (a cached loader per driver, `src/<driver>-library.ts`; types with
  `import type`), and re-exported only from its `/sdk` entry (`neo4j-driver`, `arangojs`,
  `dgraph-js`, `gremlin`), so importing a driver loads no library (`dsr.3.8`). Memgraph builds on `@leyyo/graphdb-neo4j`
  as a peer dependency, so `neo4j-driver` has one copy. ArcadeDB and Neptune send through an
  `HttpClient` of `@leyyo/http` (`graphHttp.client`, never `fetch`); Neptune signs with
  `awsCredentials.signerOf` of `@leyyo/cloud-aws` (`awsSigV4Signer` of `@leyyo/http-signers`). Their tests attach `FetchProvider` of `@leyyo/http-fetch` (a dev
  dependency).
- No package reads environment variables; the application passes the options.
- There is no `graphdb-contracts` and no `graphdb-types`.
- Inside this repository packages resolve to their source through the `@leyyo/graphdb-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.
  Vitest leaves out the `module` condition: the AWS SDK points it at files Node cannot load.

## Code

The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are: English, JSDoc on
every export, `.ts` extensions in relative imports, `import type`, full strictness, no `any`,
standard TC39 decorators, `@leyyo/core` imported first.

- Graph databases are data sources (the leyyo `dsr` rule), not providers (`prv.6.1`): a driver
  `Graphdb{Driver}` extends `GraphdbBase`, its setup `GraphdbSetup` (`.configure(...)`,
  `.native(...)`, `.attach()`); its config `Graphdb{Driver}Config` (`GRAPHDB_{DRIVER}_*`, most
  extending `GraphdbServerConfig`) is on demand. `.attach()` adds the connection to the pool
  (`graphs.get(name)`, `main` by default, `@InjectGraph`), and `GraphHost` reads every config at
  bootstrap and registers the connections with `connections` of `@leyyo/core`: a graph database is
  `outbound` (`static direction`), so a connection opens on its first call (`ensureOpen` in the
  base), at bootstrap only when eager (`eager`, `GRAPHDB_{DRIVER}_EAGER`, `GRAPHDB_EAGER`, which
  wins; the memory graph is eager by default, `static defaultEager`). Tests that need an open at
  bootstrap (the contract suite) configure `eager: true`.
- A driver maps the errors of its library to the error classes of `@leyyo/graphdb` in
  `errorClassOf`. A client of our own (ArcadeDB, Neptune) throws them itself.
- `GraphHost` registers a non-critical health check per connection (`graphdb-<name>`) in
  `healthChecks` of `@leyyo/core`, and `graphdbMetrics`
  (`graphdb_operations_total{connection, op, result}`,
  `graphdb_operation_duration_seconds{connection, op}`) creates its metrics through
  `metricFactory` of `@leyyo/core` at their first use, measured in the base for every driver;
  labels never hold the query, its parameters, node ids or graph labels (`inf.4.3`). The package
  never depends on `@leyyo/app-infra` (`inf.8.1`); it plugs into those contracts when the
  application imports it. Tests read them from the recorder of `testTool.infra()` (`infra: true`
  in the contract suite).
- Hooks (`docs/hooks.md` of leyyo/common-mono): `graphs.hook(...)` attaches a `GraphdbHook`
  (`SourceHook` of `@leyyo/core`) or a transport to `graphdbHooks` (`src/hooks.ts`, not exported).
  `GraphdbBase.connect()` calls `sourceHookTool.opened(...)` after a successful open and `close()`
  calls `sourceHookTool.closed(...)`, so every driver and the memory graph report; `graphs.$testReset()`
  forgets the hooks too.
- A connection's own hooks (`.hook(...)` of `GraphdbSetup`, the one setup method that repeats)
  are a `HookSet<GraphdbHook>` of that setup. They travel like `.native(...)`: the factory's last
  argument, then the last constructor parameter of the driver and of `GraphdbBase`, which passes
  them as `own` to `sourceHookTool.opened(...)` and `closed(...)`. A new driver passes `hooks`
  through the same way. `graphs.hook(...)` takes `HookAddOptions` (`override`). Tests that use
  `sourceHooks` reset it in their cleanup.
- Every package registers itself with `packageGuard` in `src/leyyo/guard.ts`, the first import of its
  `index.ts`.
- Error texts live in `workspaces/base/src/assets/i18n/en.json` (the leyyo `txt` rule); a test
  checks them.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, named by their id
  (`[graphdb-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono).
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- Test runs are quiet: console output shows only for failing tests.
- The memory graph of `@leyyo/graphdb/testing` (`GraphdbMemory`, `prv.6.8`) runs the shared
  suite always, without a server.
- The shared helpers come from `@leyyo/core/testing` (`testTool`: config sources, `codeOf`,
  `rejectionOf`, `flush`, a recording transport, `envOf`) and `@leyyo/test/vitest`
  (`guardSuite` for every `guard.test.ts`, `dataSourceContractSuite` for the contract of the area
  in `workspaces/base/test/contract.test.ts`, `vitestKit.httpServer`); they are dev dependencies of
  the root. The contract runs through the fake driver of the base (`test/fake.ts`); the pool's `$testReset` also forgets the health checks the host registered.
- Every driver runs the shared suite of `@leyyo/graphdb-testing` (`graphSuite`) when its own keys
  are set (`dsr.7.1`; `testTool.envOf('GRAPHDB_NEO4J')` reads `_URL`, `_USER`, `_PASSWORD`,
  `_DATABASE`) and is skipped otherwise; each also has tests without a server (error mapping,
  `vitestKit.httpServer` as the server of ArcadeDB and Neptune). Their values are in the "Env" blocks of the leyyo
  catalog (`test-containers/README.md` of leyyo/docker-compose; start a container with
  `docker compose -f ~/projects/leyyo/docker-compose/test-containers/compose.yaml --profile <name> up -d`):
  | Keys                                                            | Local container |
  | --------------------------------------------------------------- | --------------- |
  | `GRAPHDB_NEO4J_URL`, `_USER`, `_PASSWORD`, `_DATABASE`          | `ly-neo4j`      |
  | `GRAPHDB_MEMGRAPH_URL`, `_USER`, `_PASSWORD`                    | `ly-memgraph`   |
  | `GRAPHDB_DGRAPH_URL`                                            | `ly-dgraph`     |
  | `GRAPHDB_ARANGO_URL`, `_USER`, `_PASSWORD`, `_DATABASE`         | `ly-arangodb`   |
  | `GRAPHDB_ARCADE_URL`, `_USER`, `_PASSWORD`, `_DATABASE`         | `ly-arcadedb`   |
  | `GRAPHDB_GREMLIN_URL` (TinkerGraph)                             | `ly-gremlin`    |
  | `GRAPHDB_GREMLIN_TX_URL` (TinkerTransactionGraph, transactions) | `ly-gremlin-tx` |
  | `GRAPHDB_NEPTUNE_URL`, with `GRAPHDB_NEPTUNE_REGION` for IAM    | none            |
- The suite works in a scope of its own (a label, a collection, predicates), so a shared server is
  fine. ArcadeDB needs its database first:
  `JAVA_OPTS="-Darcadedb.server.rootPassword=... -Darcadedb.server.defaultDatabases=kg[root]"`.
- A run against the real servers is recorded in `docs/real-runs.json`: every suite gated on a
  server's keys says what it runs against (`vitestKit.useRealRun(...)` of `@leyyo/test/vitest`,
  first in its `describe`). Record with a full run, the server keys set and `LEYYO_REAL_RUNS=1`
  (`LEYYO_REAL_RUNS=1 npm test`), never with a filter (`-t`, one file): the line counts the tests
  that ran. Without the switch nothing is written.

## Before committing

`npm run check` must pass. Packages version on their own: every commit raises the version of each package it changes and leaves the others as they are. Stage the files (`git add`), then `leyyo commit "<message>"` raises the build number of the changed packages when needed (`leyyo bump minor -w <workspace>` and the like for a bigger step). The pre-commit hook (`leyyo guard`) refuses a commit that leaves a changed package at its version in `HEAD` or moves the version of a package that did not change.
