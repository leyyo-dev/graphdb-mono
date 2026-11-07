# Contributing

Leyyo monorepo of graph databases (the leyyo `mon` rules). The base package `@leyyo/graphdb` lives
in `workspaces/base`; every driver is `@leyyo/graphdb-{role}` in `workspaces/{role}`. The root
`workspaces` field lists them in build order. The design and its decisions are in
`docs/design.md`, the later phases in `docs/todo.md`; `workspaces.md` lists the drivers. The
developer tools (version, commit, publish, banner) come from the global leyyo CLI
(`npm i -g @leyyo/cli-runner`); nothing a CI runs needs it.

## Dependencies

- `@leyyo/core` comes from the registry (leyyo/common-mono publishes it). It is a peer dependency
  of every package, and a dev dependency for its own tests.
- `@leyyo/graphdb` is a peer dependency of every driver, linked with `"*"` as a dev dependency.
- The library of a driver is installed by that driver only and re-exported from it
  (`neo4j-driver`, `arangojs`, `dgraph-js`, `gremlin`). Memgraph builds on `@leyyo/graphdb-neo4j`
  as a peer dependency, so `neo4j-driver` has one copy. ArcadeDB uses Node's `fetch`; Neptune uses
  `fetch` and the SigV4 signer of the AWS SDK.
- No package reads environment variables; the application passes the options.
- There is no `graphdb-contracts` and no `graphdb-types`.
- Inside this repository packages resolve to their source through the `@leyyo/graphdb-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.
  Vitest leaves out the `module` condition: the AWS SDK points it at files Node cannot load.

## Code

The code rules of leyyo/common-mono's `CONTRIBUTING.md` apply here as they are: English, JSDoc on
every export, `.ts` extensions in relative imports, `import type`, full strictness, no `any`,
standard TC39 decorators, `@leyyo/core` imported first.

- Graph databases are not providers (`prv.6.1`): a driver extends `GraphDatabase`, its setup
  `GraphSetup`; `.attach()` adds the connection to the pool (`graphs.get(name)`, `@InjectGraph`),
  and `GraphHost` opens and closes them with the lifecycle.
- A driver maps the errors of its library to the error classes of `@leyyo/graphdb` in
  `errorClassOf`. A client of our own (ArcadeDB, Neptune) throws them itself.
- When the application has imported `@leyyo/app-infra`, `GraphHost` registers a non-critical
  health check per connection (`graphdb-<name>`); the package never loads it itself. The host also
  attaches `graphdbMetrics` (`graphdb_operations_total{connection, op, result}`,
  `graphdb_operation_duration_seconds{connection, op}`), measured in the base for every driver;
  labels never hold the query, its parameters, node ids or graph labels (`inf.4.3`).
- Every package registers itself with `packageGuard` in `src/guard.ts`, the first import of its
  `index.ts`.
- Error texts live in `workspaces/base/src/assets/i18n/en.json` (the leyyo `txt` rule); a test
  checks them.

## Tests

- Vitest; tests live in each package's `test/` folder as `*.test.ts`, with hierarchical ids.
- Test runs are quiet: console output shows only for failing tests.
- The memory graph of `@leyyo/graphdb/testing` (`MemoryGraphDatabase`, `prv.6.8`) runs the shared
  suite always, without a server.
- Every driver runs the shared suite of `@leyyo/graphdb/testing` (`graphSuite`) when its URL is
  set and is skipped otherwise; each also has tests without a server (error mapping, a fake HTTP
  server for ArcadeDB and Neptune):
  | Variable       | Form                                                   | Local container                  |
  | -------------- | ------------------------------------------------------ | -------------------------------- |
  | `NEO4J_URL`    | `neo4j://user:password@host:7687[/database]`           | `neo4j:5`                        |
  | `MEMGRAPH_URL` | `bolt://[user:password@]host:7687`                     | `memgraph/memgraph`              |
  | `DGRAPH_URL`   | `dgraph://[user:password@]host:9080`                   | `dgraph/standalone`              |
  | `ARANGO_URL`   | `http://user:password@host:8529/database`              | `arangodb:3.12`                  |
  | `ARCADE_URL`   | `http://user:password@host:2480/database`              | `arcadedata/arcadedb`            |
  | `GREMLIN_URL`  | `ws://[user:password@]host:8182/gremlin` (TinkerGraph) | `tinkerpop/gremlin-server:3.7.3` |
  | `NEPTUNE_URL`  | `https://host:8182`, with `NEPTUNE_REGION` for IAM     | none                             |
- The suite works in a scope of its own (a label, a collection, predicates), so a shared server is
  fine. ArcadeDB needs its database first:
  `JAVA_OPTS="-Darcadedb.server.rootPassword=... -Darcadedb.server.defaultDatabases=kg[root]"`.

## Before committing

`npm run check` must pass. Every commit raises the version, the same in every workspace:
`leyyo commit "<message>"` raises the build number when needed. The pre-commit hook
(`leyyo guard`) refuses a commit whose version is not greater than the one in `HEAD`.
