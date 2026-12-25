# leyyo/graphdb-mono design

Status: agreed and built, 2026-11-07. No open questions; the decisions are in section 11.

## 1. Goal and scope

Named connections to graph databases, set up the same way for every database and handed to the
application through DI. It follows leyyo/sql-mono: a thin layer, not a data access library.

- one setup chain per database, with the same Leyyo options for all of them,
- named connections, opened on their first call (at bootstrap when eager, section 12) and closed
  at shutdown,
- one `execute` for a query in the database's own language, the driver's own client (`native`)
  for everything else,
- one set of error classes, mapped from every driver's errors.

Out of scope, for good or for now:

- **A common graph API.** No `addNode`, `addEdge`, `neighbors`, ... Every database keeps its own
  language (Cypher, AQL, DQL, Gremlin, ArcadeDB SQL); decided 2026-11-07.
- **Environment variables.** The application reads its config and passes the values; no package
  reads `process.env`.
- **OGMs, migrations, schema management.**
- **Batches.** The application uses `native` (see `todo.md`). Transactions came 2026-11-11
  (section 7), streams 2026-12-23 (section 13).
- **Ping loops.** Health checks and metrics go through the contracts of `@leyyo/core`
  (`healthChecks`, `metricFactory`), which `@leyyo/app-infra` plugs into (decision 11).

## 2. Not providers

Databases are not providers (`prv.6.1`). The shape is the one of sql-mono:

| sql-mono      | graphdb-mono   | Role                                                                       |
| ------------- | -------------- | -------------------------------------------------------------------------- |
| `SqlDatabase` | `GraphdbBase`  | abstract base of a connection; drivers extend it                           |
| `SqlSetup`    | `GraphdbSetup` | the setup chain, ending with `.attach()`                                   |
| `sqls`        | `graphs`       | the pool of attached connections, by name                                  |
| `SqlHost`     | `GraphHost`    | joins the lifecycle: opens the eager ones at bootstrap, closes at shutdown |
| `@InjectSql`  | `@InjectGraph` | lazy accessor over the pool                                                |

The setup keeps the rules of the provider chain where they fit (`prv.7`): a `create(name?)` per
driver, setup and running in two classes, each setup method called once, a setup attached once,
a setup left without `.attach()` attached at the start, nothing attached on import.

## 3. Packages

| Folder                | Package                   | Database                                                      | Language       | Library                                                          |
| --------------------- | ------------------------- | ------------------------------------------------------------- | -------------- | ---------------------------------------------------------------- |
| `workspaces/base`     | `@leyyo/graphdb`          |                                                               |                | none                                                             |
| `workspaces/neo4j`    | `@leyyo/graphdb-neo4j`    | Neo4j (Bolt)                                                  | Cypher         | `neo4j-driver`                                                   |
| `workspaces/memgraph` | `@leyyo/graphdb-memgraph` | Memgraph (Bolt)                                               | Cypher         | none; on `@leyyo/graphdb-neo4j`                                  |
| `workspaces/dgraph`   | `@leyyo/graphdb-dgraph`   | Dgraph (gRPC)                                                 | DQL            | `dgraph-js`                                                      |
| `workspaces/arango`   | `@leyyo/graphdb-arango`   | ArangoDB (HTTP)                                               | AQL            | `arangojs`                                                       |
| `workspaces/arcade`   | `@leyyo/graphdb-arcade`   | ArcadeDB (HTTP API)                                           | SQL, Cypher, … | none; `@leyyo/http` (peer)                                       |
| `workspaces/neptune`  | `@leyyo/graphdb-neptune`  | AWS Neptune (HTTPS, IAM)                                      | openCypher     | `@leyyo/http`, `@leyyo/http-signers`, `@leyyo/cloud-aws` (peers) |
| `workspaces/gremlin`  | `@leyyo/graphdb-gremlin`  | any Gremlin Server: JanusGraph, TinkerPop, Cosmos DB, Neptune | Gremlin        | `gremlin`                                                        |

- The folder `neptune` instead of `aws` (as first written in `workspaces.md`): AWS has other
  databases too, and the package name says the database, like every other driver.
- No `graphdb-types` and no `graphdb-contracts`: nothing is shared with front ends.
- `@leyyo/core` and `@leyyo/graphdb` are peer dependencies of every driver.
- A driver is the only package that installs its library, and re-exports it from its `/sdk` entry
  (`prv.3.2`; `neo4j` from `@leyyo/graphdb-neo4j/sdk`, `dgraph`, `aql` / `arangojs` / `Database`,
  `gremlin`), never from its main entry, so importing the driver loads no library.
- **Memgraph** speaks Bolt and Cypher, so it uses `neo4j-driver` too. To keep one copy of the
  library, `@leyyo/graphdb-memgraph` builds on `@leyyo/graphdb-neo4j` as a peer dependency
  (like `pubsub-redis` on `cache-redis`): `GraphdbMemgraph extends GraphdbNeo4j`, with its own
  `tech`, default port and error mapping.
- **Neptune** speaks openCypher over HTTPS (`POST /openCypher`), signed with SigV4 when IAM is on.
  That keeps it off `neo4j-driver`. Gremlin on Neptune goes through `@leyyo/graphdb-gremlin`; its
  IAM signing comes later (`todo.md`).
- `@leyyo/graphdb` never imports a driver or a library.
- Inside the repository packages resolve to their source through the `@leyyo/graphdb-mono`
  condition.

## 4. Setup

```ts
const main = GraphdbNeo4j.create().configure(GRAPHDB_NEO4J_CONFIG).attach(); // GRAPHDB_NEO4J_*
const social = GraphdbArango.create('social')
  .configure({ url, database: 'social', user, password })
  .native({ loadBalancingStrategy: 'ROUND_ROBIN' })
  .attach();
```

- The leyyo `dsr` rule: `create(name?)` (kebab-case, `main` without one), one `.configure(...)`
  (the options, or the config's token, class or an arrow returning it, read at bootstrap), an
  optional `.native(...)` with the library's own options and `.attach()`. Another name reads
  `GRAPHDB_{DRIVER}_{NAME}_*`. Where the options and `.native(...)` set the same thing, the options
  win and the driver warns.
- Memgraph only speaks Neo4j's Bolt protocol: its class extends `GraphdbNeo4j`, its config
  (`GRAPHDB_MEMGRAPH_*`) is its own with no fallback (`dsr.5.7`).
- `.attach()` creates the connection, adds it to the pool and returns it. Nothing connects before
  bootstrap; then `GraphHost` opens the eager connections, and any other opens on its first call
  (section 12).

## 5. Common options

```ts
interface GraphdbServerOptions {
  url: string; // the driver's scheme: neo4j:// bolt:// http(s):// ws(s):// dgraph://
  database?: string; // Neo4j database, ArangoDB database, ArcadeDB database
  user?: string;
  password?: string;
  pool?: { max?: number; idleTimeoutMs?: number };
  connectTimeoutMs?: number;
  queryTimeoutMs?: number;
  eager?: boolean; // GraphdbOpenOptions: open at bootstrap (section 12)
}
```

- One type for all, because every graph database is a server reached by a URL. Each driver
  narrows what is required (ArangoDB and ArcadeDB need `database`; Neptune with IAM takes no
  `user` / `password`).
- Credentials are never read from the URL's user info; they come in `user` and `password`.
- Values come from the options or from the driver's config, `GraphdbServerConfig` under the
  driver's prefix (`GRAPHDB_NEO4J_URL`, `_POOL_MAX`, ...).

## 6. DI and the pool

```ts
graphs.get(); // GraphdbBase named `main`
graphs.get('social');
graphs.get(GraphdbArango, 'social'); // typed: `native` is arangojs's Database
graphs.find('social');
graphs.list();

@Injectable()
class FriendService {
  @InjectGraph('social')
  accessor db!: GraphdbBase;
  @InjectGraph(GraphdbArango, 'social')
  accessor arango!: GraphdbArango;
}
```

As in sql-mono: lazy accessors, a missing connection or one of another class is a
`DeveloperError` on first access. `GraphHost` is `@Injectable`, joins the application when
`@leyyo/graphdb` is imported, reads the config of every connection at bootstrap, opens the eager
ones then (a required one that fails stops the start) and leaves the others for their first call
(section 12). Opening verifies the connection (`verifyConnectivity`, a version call, ...). It
closes them at shutdown; a connection that fails to close is logged as a warning and the others still close.
An open in flight is shared by a second `connect` (a probe) and waited for by `close`, which then
closes its client, so a shutdown during a probe leaves no client open (wave 4, 2026-11-16).
Opening takes at most the query ceiling (`queryTimeoutMs`, 5 minutes by default, `0` off,
`dsr.10.3`): it ends with a check of the database, and arangojs, dgraph and the HTTP drivers have no
connect limit of their own; a client that opens after it is closed.

## 7. The connection

```ts
abstract class GraphdbBase<N = unknown> {
  readonly name: string;
  readonly tech: string; // 'neo4j', 'memgraph', 'dgraph', 'arango', 'arcade', 'neptune', 'gremlin'
  readonly native: N;
  execute<R = Record<string, unknown>>(
    query: string,
    params?: GraphParams,
  ): Promise<GraphResult<R>>;
  mapError(e: unknown, op?: string): BaseError;
}

type GraphParams = Record<string, unknown>;

interface GraphResult<R> {
  rows: R[];
}
```

- `execute` runs one query in the database's own language with named parameters, each in its
  own form: `$name` (Cypher, openCypher), `@name` (AQL), `$name` declared in the query (DQL),
  bindings by name (Gremlin), `:name` (ArcadeDB SQL). No rewriting, with one exception: Dgraph binds
  variables in the query of a request only, so the driver writes the parameters of the N-Quads of a
  write into their text, as escaped literals (`dgraph-nquads.ts`; 2026-12-24).
- What a row is, per driver:
  | Driver          | `rows`                                                                        |
  | --------------- | ----------------------------------------------------------------------------- |
  | Neo4j, Memgraph | one object per record (`record.toObject()`); integers as numbers (section 11) |
  | Neptune         | the `results` array of the openCypher answer                                  |
  | ArangoDB        | every item of the cursor (`cursor.all()`)                                     |
  | Dgraph          | the answer's JSON as one row (a DQL answer is one object of named blocks)     |
  | ArcadeDB        | the `result` array of the command answer                                      |
  | Gremlin         | every item of the traversal's result set                                      |
- Neo4j and Memgraph run `execute` as an auto-commit query in a write session (Memgraph allows
  schema changes only there, Neo4j `CALL { ... } IN TRANSACTIONS`); Dgraph's
  `execute` runs a query, or an upsert or mutation block as a write committed at once (section 11).
- No counters of changed nodes or edges in the result: the databases count different things.
  Who needs them reads them from `native`.
- Whatever `execute` does not cover goes through `native`; its errors are the library's own, and
  `mapError` turns them into the classes of section 8.
- `transaction(work, options?)` (2026-11-11) runs `work(tx)`: its `tx.execute` calls are
  committed when `work` ends and rolled back when it throws, which `transaction` throws again,
  as it is (2026-11-14). Only the database's own failures (begin, a query, commit) tell the state
  of an optional connection; an error of the work never marks it down. A query after the end is the developer error `leyyo.graphdb.transaction-ended`. Measured
  as the operation `transaction`. Per driver:
  | Driver                                                                            | Transaction                                                                                                                                                                                                                                                                                                                                                                                          |
  | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Neo4j, Memgraph                                                                   | `session.beginTransaction()` of a write session, closed with it                                                                                                                                                                                                                                                                                                                                      |
  | ArangoDB                                                                          | a stream transaction; the collections it writes are given: `{ write: ['x'] }`                                                                                                                                                                                                                                                                                                                        |
  | ArcadeDB                                                                          | a session of the HTTP API: `/begin`, the session header, `/commit`, `/rollback`                                                                                                                                                                                                                                                                                                                      |
  | Dgraph                                                                            | `newTxn()`: its writes uncommitted until `commit`, `discard` on rollback (2026-12-18)                                                                                                                                                                                                                                                                                                                |
  | Gremlin                                                                           | a session of its own (a second `Client` with a session id), ended with `g.tx().commit()` / `rollback()` and closed (2026-11-12); a graph without transactions refuses, asked once per connection with `graph.features().graph().supportsTransactions()` (TinkerGraph: `false`), a server that does not answer it (Neptune) is taken to have them; tested on TinkerTransactionGraph (`ly-gremlin-tx`) |
  | Neptune                                                                           | none: openCypher over HTTP runs one request at a time                                                                                                                                                                                                                                                                                                                                                |
  | The ones without refuse with the developer error `leyyo.graphdb.no-transactions`. |

## 8. Errors

One class per kind (`err.1.2`), in `@leyyo/graphdb`, extending the base classes of `@leyyo/core`;
the original error is the `cause`, no class carries a code (`err.1.1`).

| Class                      | Extends                   | When                                                                           |
| -------------------------- | ------------------------- | ------------------------------------------------------------------------------ |
| `GraphUnavailableError`    | `ServiceUnavailableError` | the server cannot be reached, the connection broke, no free connection in time |
| `GraphAuthenticationError` | `BaseError` (500)         | the server refused the credentials, the signature or a grant: a setup problem  |
| `GraphTimeoutError`        | `GatewayTimeoutError`     | one operation timed out or was killed for its runtime                          |
| `GraphQuotaError`          | `TooManyRequestsError`    | throttling, too many requests, a resource limit of the server (429)            |
| `GraphConstraintError`     | `ConflictError`           | a uniqueness or existence constraint failed, a unique index refused a document |
| `GraphConflictError`       | `ConflictError`           | a deadlock, a write-write conflict, an aborted transaction; retrying may help  |
| `GraphQueryError`          | `BaseError`               | the query is wrong: syntax, unknown function or collection, wrong types        |
| `GraphDatabaseError`       | `BaseError`               | any other failure of the database or its library                               |

- Only `GraphUnavailableError` marks an optional connection down (`connections.report` of
  `@leyyo/core` looks at `ServiceUnavailableError`); a refused grant, a timed-out or a throttled
  query fails that call only (2026-11-14, decision 13).
- Params: `connection` (the connection name), `driver` (its `tech`), `op` (`execute`, `connect`, `close` or what the caller
  gives `mapError`), and `constraint` when the library tells it. Never the query parameters.
- Setup mistakes are `DeveloperError`s with `leyyo.graphdb.*` keys; their texts are in
  `src/assets/i18n/en.json` (`txt`).

## 9. Tests

- `@leyyo/graphdb-testing` ships the shared suite every driver must pass (`graphSuite`): setup
  checks, the pool, `execute` with parameters, the error classes. The queries of the suite are
  given by each driver in its own language.
- The base tests run on a fake driver. Every driver runs the suite when its own keys are set
  (`GRAPHDB_{DRIVER}_URL`, `_USER`, `_PASSWORD`, `_DATABASE`) and is skipped otherwise.
- A local run, in throwaway containers: `neo4j:5`, `memgraph/memgraph`, `dgraph/standalone`,
  `arangodb:3.12`, `arcadedata/arcadedb`, `tinkerpop/gremlin-server`. Neptune has no local image;
  its HTTP and signing are tested against a fake server, the real one only with `GRAPHDB_NEPTUNE_URL`.

## 10. Phases

1. Everything at once (decided 2026-11-07): the base, Neo4j, Memgraph, Dgraph, ArangoDB, ArcadeDB,
   Neptune (openCypher) and Gremlin.

## 11. Decisions

Taken on 2026-11-07:

1. **Package names.** `@leyyo/graphdb` and `@leyyo/graphdb-{role}` (`mon`), not `graph-*`; the
   folder `neptune`, not `aws`.
2. **Query surface.** `execute` in the database's own language; no common graph API.
3. **Neptune.** openCypher over HTTPS now; Gremlin through `@leyyo/graphdb-gremlin`, a package of
   its own for every Gremlin Server.
4. **Phases.** Every driver at once, Gremlin included.
5. **Neo4j integers.** Read whole (2026-11-16, the IEEE 754 row of the org's standards): a row
   holds a safe integer as a number and a larger one as the string of its digits, like dgraph;
   temporal and spatial values keep number fields, as `disableLosslessIntegers` built them before.
   `.native({ disableLosslessIntegers: false })` keeps neo4j's `Integer`, `true` the driver's
   lossy numbers. Parameters go the other
   way (2026-11-14): a safe integer is sent as an `Integer` (Bolt sends a JS number as a `Float`,
   which `LIMIT $n` refuses), other numbers as `Float`.
6. **ArcadeDB transport.** The HTTP API through the `http-client` provider of `@leyyo/http` (see
   decision 14); the language per connection
   (`language` of the options, `sql` by default) and per call in `native` (`ArcadeClient`).
7. **Dgraph writes.** `execute` is a read-only DQL query; mutations, upserts and schema changes
   through `native`. Changed 2026-12-18 (todo graphdb-5): an upsert block or a mutation block of
   N-Quads in `execute` is a write (`dgraphBlocks` reads it into a `Request` with its query and
   mutations), committed at once; `transaction` is a `newTxn()`. Schema changes stay on `native`.
8. **Neptune auth.** IAM optional (`isIam`, with `region`); credentials from the AWS SDK's default
   chain, or a provider function in the options (`credentials`), never keys in the config.
9. **HTTP clients of our own.** `ArcadeClient` and `NeptuneClient` throw the error classes of
   `@leyyo/graphdb` themselves; their failures (`ArcadeFailure`, `NeptuneFailure`) are the causes.
10. **Memory graph** (`prv.6.8`). `GraphdbMemory` in `@leyyo/graphdb/testing`, `tech`
    `memory`, configured with `.configure({})`. Its `native` is a `MemoryGraph`: nodes and edges
    with labels, types and properties, unique constraints, finding, neighbors, traversals to a
    depth and shortest paths. It runs no query language, since the drivers share none: `execute`
    refuses every query with a `DeveloperError`. `graphSuite` runs against it; its `wrong` query
    is optional for this.
11. **Health and metrics** (2026-11-07; through `healthChecks` and `metricFactory` of `@leyyo/core`
    since 2026-11-16, no longer through `@leyyo/app-infra`). A non-critical check
    `graphdb-<name>` per connection, and `graphdb_operations_total{connection, op, result}` and
    `graphdb_operation_duration_seconds{connection, op}`, measured in the base around `connect`,
    `execute` and `ping`, so every driver has them; `ping` is its own `op`, as in columnar-mono.
    `result` is `ok`, `conflict` (`GraphConflictError` or `GraphConstraintError`, 409) or `error`.
    The labels never hold the query, its parameters, node ids or graph labels (`inf.4.3`).
12. **Hooks** (2026-11-08, `docs/hooks.md` of leyyo/common-mono). `graphs.hook(hookOrTransport,
options?)` attaches a `GraphdbHook` (`= SourceHook`) or a transport; the base tells them
    `opened` after a connection opened and `closed` after it closed (channels `graphdb.opened`,
    `graphdb.closed`), with secrets of the driver's config as digests. No graph driver shares a
    connection of another repo (Memgraph has its own config, `dsr.5.7`), so `sharedWith` is never
    set.
13. **Throttling is a 429** (the user, 2026-11-15). Throttling, too many requests or a resource
    limit of the server (Neptune's `ThrottlingException` and `TooManyRequestsException`, a 429 of
    Gremlin Server, ArangoDB or ArcadeDB, Dgraph's `RESOURCE_EXHAUSTED`, Neo4j's out-of-memory and
    `ResourceExhaustion`) is `GraphQuotaError`, a `TooManyRequestsError` (429), in every leyyo
    package; never a 504 and never a 503. Before, it was `GraphTimeoutError` (504). A timeout stays
    `GraphTimeoutError`; neither marks a connection down. A failed DNS lookup (`EAI_AGAIN`) is a
    network failure like a refused connection (`GraphUnavailableError`).
14. **HTTP through `@leyyo/http`** (the user, 2026-11-16; breaking; onto `HttpClient` 2026-12-18,
    graphdb-207). `graphHttp.client(...)` gives each ArcadeDB and Neptune connection an
    `HttpClient` of `@leyyo/http` (`htp.2.2`: no `fetch`), made on its first request, on the
    provider of the `http-client` area that the application attached. Until 2026-12-18 it sent
    through the provider itself, since `HttpClient` reserved `Authorization` and turned every error
    status into an `HttpError`; `@leyyo/http` 2.0.64 closed both gaps (http-10): `basicAuth` carries
    ArcadeDB's user, `signer` Neptune's SigV4 (`awsCredentials.signerOf` of `@leyyo/cloud-aws`, on
    `awsSigV4Signer` of `@leyyo/http-signers`), and `shouldReturnErrorStatus` gives the error answer
    back, so the drivers map the vendor's own answer (Neptune's `code`, ArcadeDB's `exception`) to
    the error classes of `@leyyo/graphdb` (htp.6.2, htp.6.4: only the class decides afterwards).
    The client is `external` (no context to the database), never retries (every request is a
    `POST`) and has no circuit. `graphHttp` reads the answer with `stream` and parses it itself:
    `HttpClient` parses JSON with `JSON.parse`, which rounds integers beyond 2^53, while the
    drivers give them as decimal strings like the neo4j driver. So `graphHttp` keeps its deadline
    over the headers and the body (the query timeout, else the provider's, else none; `stream`'s
    own `timeoutMs` holds the headers only) and reads answers without a size limit unless the
    provider has one. A timeout is `GraphTimeoutError`, a failed, broken or canceled connection
    `GraphUnavailableError` (`graphHttp.errorClassOf`, used by `GraphdbBase.mapError`). Without a
    provider `leyyo.graphdb.http.missing-provider` (a `DeveloperError` with the fix) is thrown.
    `@leyyo/http` is an optional peer of the base (loaded on the first request only) and a peer of
    the ArcadeDB and Neptune drivers. The client takes the connection's `insecure` too, so the
    transport policy lists an exception for the connection and one for its client.
15. **Open on the first call** (2026-11-27, broker-308). A connection opens on its first call
    unless it is eager, the drivers load their library with `await import(...)` when it opens, and
    each driver re-exports its library from its `/sdk` entry only (section 12).

16. **Streams** (2026-12-23, todo graphdb-6). `stream(query, params?)` gives the rows as an
    `AsyncIterable`, the shape and the names of leyyo/sql-mono's `stream`; section 13.

## 12. When a connection opens (decided 2026-11-27)

- `GraphHost` reads and checks the options of every attached connection at bootstrap, so a missing
  or wrong key stops the start whether the connection opens then or not. It registers each with
  `connections` of `@leyyo/core` (`ConnectionSpec`: `open`, `probe`, `unavailable`, `direction`,
  `isEager`) and starts them: an eager connection opens at bootstrap, any other is idle until its
  first call (`execute`, `transaction`, `getRecord`, `setRecordIf`, `ping`), which opens it through
  `connection.ensureOpen()` (`openOnFirstUse` of `GraphdbBase`; concurrent first calls share one
  open). A graph database is `outbound` (`static direction`). The health check of an idle
  connection is `UP` without a ping, and the ping never opens it.
- Which connection is eager: `GRAPHDB_EAGER` (`GraphdbConfig`, `GRAPHDB_CONFIG`, for every
  connection) wins; else the connection's own `eager` (`GraphdbOpenOptions`, which
  `GraphdbServerOptions`, Neptune's options and `GraphdbMemoryOptions` extend; the key
  `GRAPHDB_{DRIVER}_EAGER`, `GRAPHDB_{DRIVER}_{NAME}_EAGER` for a named one); else the driver's
  `static defaultEager` (`false` on `GraphdbBase`, `true` for the memory graph, which opens nothing
  real). `$leyyo.isEager()` gives the result once the config is loaded.
- A driver loads its library in `open()` with `await import(...)` (types with `import type`), through
  a cached loader per driver (`src/<driver>-library.ts`), and re-exports it only from
  `@leyyo/graphdb-{driver}/sdk`; the main entry no longer exports `neo4j`, `dgraph`, `aql`,
  `arangojs`, `Database` or `gremlin` (breaking). A process whose connection never opens never
  loads the library. Error mapping needs no loaded library: the gRPC codes of Dgraph are written in
  the driver, an ArangoDB answer is told by its `isArangoError` mark, and before the load no error
  can be one of the library's classes.
- A first open that fails fails that call: a required connection tries again on its next call, an
  optional one is marked down and reopened in the background, as at bootstrap. After shutdown no
  call opens a connection again.
- The migrations and seeds of `@leyyo/graphdb-migrate` that run at start open only the connections
  they have steps for.
- A connection attached after `GraphHost.connect` ran (2026-12-23, record-39 of leyyo/common-mono;
  decided by proposal, by the session that works the todo, not by the user yet; the same design as
  `CacheHost` of cache-mono and `SearchHost` of search-mono): the host takes in what is attached
  late, instead of the application declaring `before: [GraphHost]` on its hook (which works, and
  stays allowed). Before, such a connection was never registered with `connections`, had no health
  check, was never opened when eager, and its first call failed. The pool tells the host of every
  attach through its own watch, `graphs.$leyyo.watch` (`createAttachWatch` of `@leyyo/core` 2.0.269,
  the floor of the base since; the host watches from the moment it took its list until its shutdown
  hook). The host registers it with `connections` in the attach itself, so its first call opens it
  whichever hook uses it first, and gives it its health check; reading its config and
  `connections.start` (the open of an eager one) run in the background. `GraphHost.connectLate`, a
  hook of `ready` and of `verify` (after every ready hook), waits for them and throws the first
  failure, so a wrong config or an eager required one that cannot open fails the start with its own
  error. After `verify` nothing waits: the failure is logged as an error (`A graph connection
attached after the start failed`) and the call fails with it; the next one tries again. The
  shutdown hook closes everything attached, late ones included, and ends the watch: one attached
  after it is not opened (graphdb-t232 … graphdb-t234). Not covered: a host that is itself first
  loaded inside a hook (a plain `import()` with no static import of `@leyyo/graphdb` anywhere) has
  no bootstrap hook in that start, so nothing watches. Known limit, kept on purpose: a connection
  attached while the application runs gets no decorated classes.
- A connection attached after the steps of the start ran is warned of (2026-12-23, record-39 of
  leyyo/common-mono; decided by proposal, by the session that works the todo, not by the user yet;
  the warning of the sql, document and search migrate hosts). The start has one pass:
  `GraphdbMigrateHost.migrate` runs the migrations once and `GraphdbSeedHost.seed` the seeds once,
  at the end of bootstrap, over the list of that moment; a connection attached after a pass (inside
  a later hook, or while the application runs) gets none of that pass, as before. What changed is
  that it is no longer silent: `GraphdbMigrateHost.migrate` (not in a task) observes the pool's
  watch (`observe` of `AttachWatch`, `@leyyo/core` 2.0.270: told after the base host took the
  connection, cannot refuse or break the attach), and an attach after a pass logs the developer
  warning `leyyo.graphdb.migrate.late.source` (`skipped`: `migrations` once the migrate pass ran,
  `seeds` once the seed pass ran; `hint`, `fix`), once per name. So one attached in a bootstrap hook
  between the two passes is warned of its migrations only: it still gets its seeds, unmigrated,
  which the late passes of sql, document and search fix and this host does not (left in record-39).
  Not a warning when neither `GRAPHDB_MIGRATE_ON_START` nor `GRAPHDB_SEED_ON_START` is on: the check
  of the history alone would make every application that attaches at runtime warn. No counts of
  pending steps: they need the history, so an open connection, and the warning opens nothing. The
  base host's `unwatch()` at shutdown ends the observer. The fix is
  `graphdbMigrate.migrate(['--<tech>', name])` after the attach. The floor of `@leyyo/core` in the
  migrate package is 2.0.270 for it (was 2.0.185) (graphdb-t234).
  Changed the next day (below): only one attached while the application runs is still warned of.
- A connection attached after `GraphdbMigrateHost.migrate` ran gets its steps in the same start
  (decided by proposal (2026-12-24); record-39 of leyyo/common-mono). Before, one attached in a
  later bootstrap hook still got its seeds, on a schema that was never migrated. `createStartRuns`
  of `@leyyo/migrate` remembers which connections had their steps, and the hosts only call it:
  `GraphdbMigrateHost.migrate` runs the first pass, `GraphdbSeedHost.seed` (end of bootstrap) first
  migrates (or checks) what was attached since, whether the seeds are on or not, and
  `GraphdbMigrateHost.finish` (`@OnVerify`) does both for what a ready hook attached, before the
  application counts as running. The lock, the history, `GRAPHDB_MIGRATE_SHOULD_CHECK` and a failing
  step (it stops the start) are those of an early connection, since every pass goes through
  `migrateRunner`. Without a late connection a later pass reads the list and nothing else. In a task
  all three do nothing: the task runs after the bootstrap stage, over everything attached by then.
  While the application runs nothing runs by itself, since no start is left to fail; the warning
  `leyyo.graphdb.migrate.late.source` stays for it. The logic is in `@leyyo/migrate` and not here,
  one copy for the areas (graphdb-t236, graphdb-t237).
- An optional connection that is down at start stops nothing (2026-12-24; `createStartRuns` of
  `@leyyo/migrate` 2.0.32, the floor of the migrate package). Before, its failed run stopped a start
  with `GRAPHDB_MIGRATE_ON_START`, although `.optional()` promises the opposite. The others get
  their steps; its own run on its return (`Connection.onRestore`), migrations before seeds. The
  optional state is read from `connections` under the area name `graphdb`, the one `GraphHost`
  registers with (graphdb-t238, graphdb-t239).

## 13. Streams (decided 2026-12-23, todo graphdb-6)

`execute` holds the whole answer in `rows`. A query over a large part of the graph (an export, a
reindex) is read with `stream` instead, the same shape and names as `stream` of leyyo/sql-mono
(`stream`, `streamRows`, `streamIdleTimeoutMs`), so the data packages read alike:

```ts
interface GraphExecutor {
  execute<R>(query: string, params?: GraphParams): Promise<GraphResult<R>>;
  stream<R>(query: string, params?: GraphParams): AsyncIterable<R>; // the connection and tx
}

for await (const stop of graphs.get('main').stream<Stop>('MATCH (s:Stop) RETURN s.no AS no')) {
  if (isEnough(stop)) break; // ends the query, gives the session back
}
```

- **Rows, not batches.** The loop gets one row at a time, what a row is being the driver's as for
  `execute`. The driver reads `streamBatchRows` rows from the server at a time (1000 by default, the
  default fetch size of neo4j-driver and batch size of an ArangoDB cursor; `0` leaves it to the
  library; at most 1000000) and asks for the next batch only when the loop wants more: the reader's
  pace is the backpressure, and at most one batch waits in memory. The option counts rows and says
  so in its name; `<PREFIX>_STREAM_BATCH_ROWS` in the configs that extend `GraphdbServerConfig`.
- **Lazy.** Nothing runs before the first row is asked for (an async generator); a connection left
  for its first call opens there, and a closed one fails there with `GraphUnavailableError`.
- **Release.** The driver's stream gives its session or cursor back in a `finally`, which runs when
  the rows end, the loop breaks off (`break`, `return`, a `throw` of the loop's body) or a read
  fails. An error of the loop's body comes out as it is.
- **A reader that just stops.** A response whose client went away never ends its loop, and would
  hold the session forever. A reader that takes no row for `streamIdleTimeoutMs` (60 s by default,
  as in sql-mono; `0` turns it off) loses the stream: the session goes back at once and the
  reader's next read is `GraphTimeoutError` (`op: 'stream'`, `streamIdleTimeoutMs`). It says
  nothing of the database, so it never marks an optional connection down.
- **Time limits.** There is no per-call deadline or abort signal in this package (`execute` has
  none either); the limit of a stream is the connection's `queryTimeoutMs`, kept by the server as
  for `execute`, and breaking off the loop is the caller's abort. On Neo4j and Memgraph the limit
  is the transaction's, so it runs until the last row is read: a stream that takes longer needs a
  longer `queryTimeoutMs`. Each pull of a batch is also within the client's own bound (Neo4j's
  grace, Gremlin's request timeout), so a server that stops answering mid-stream fails the read.
- **Errors and metrics.** A failed read is mapped like an error of `execute`, with `op: 'stream'`.
  A stream is one operation, `stream`, in `graphdb_operations_total` and
  `graphdb_operation_duration_seconds`, from the first row asked for to the end of the loop, however
  many rows it read; a loop broken off is `ok`. Never one count per row.
- **In a transaction.** `tx.stream` reads inside the transaction (it sees what `tx.execute` sees)
  and is part of the `transaction` operation, not measured on its own, like `tx.execute`. A read
  after the work ended is `leyyo.graphdb.transaction-ended`, and the driver's stream is ended.
  `GraphNativeTransaction.stream` is optional: without it the base reads whole through `run`. The
  idle limit does not apply there: the transaction holds its session anyway.
- **Drivers without a server-side cursor read whole** and give the rows one by one; they do not
  refuse. This is what sql-mono does (`streamRows` reads through `run` by default), so code written
  against `stream` runs on every driver and gets the bounded memory where the database can give
  it. Refusing would make every caller branch on the driver for no gain: the answer of these
  databases arrives whole whatever the client does. There is no features mechanism in this
  repository to declare it through (the drivers differ by documented tables, as for transactions);
  the table below is the declaration.

| Driver          | `stream`                                                                                                                                                                                                                                                                                |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Neo4j, Memgraph | the async iterator of `session.run` on a session with `fetchSize: streamBatchRows`; real backpressure (Bolt `PULL n`); a reader that leaves cancels the result and the session closes, which discards the rest on the server                                                            |
| ArangoDB        | a streaming cursor (`stream: true`, `batchSize: streamBatchRows`), read batch by batch (`cursor.batches.next()`); its `ttl` is the idle limit and 5 s (at least the server's 30 s), so the server never drops it before the stream would; killed when the reader leaves or a read fails |
| Gremlin         | `client.stream` with `batchSize: streamBatchRows`: rows come as the server sends its batches, but the protocol has no pull, so a slow reader does not slow the server and what came waits in memory; a reader that leaves stops reading, the server sends the rest, which is dropped    |
| ArcadeDB        | whole: one HTTP answer                                                                                                                                                                                                                                                                  |
| Neptune         | whole: one HTTPS answer                                                                                                                                                                                                                                                                 |
| Dgraph          | whole: a DQL answer is one row                                                                                                                                                                                                                                                          |
| Memory graph    | none: it runs no query language, so `stream` refuses as `execute` does (`leyyo.graphdb.memory.no-query`)                                                                                                                                                                                |

Edge cases weighed:

- A second query of a Neo4j transaction while a stream of it is half read makes neo4j-driver buffer
  the rest of the stream; read it to its end or break off first.
- A stream of a transaction left half read when the work ends: the transaction commits; the
  stream's next read is refused and its cursor ended (ArangoDB's cursor would otherwise go with
  its `ttl`).
- In an ArangoDB transaction every cursor request (the query, each batch, the kill) goes through
  `trx.step`.
- The base tests run the contract on the fake driver (a cursor that counts its reads and its
  release); the shared suite streams on every driver with a server, in batches of 3 rows.
