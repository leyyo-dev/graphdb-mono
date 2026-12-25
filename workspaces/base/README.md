<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
                                     ░██              ░██░██
                                     ░██              ░██░██
 ░████████░██░████░██████  ░████████ ░████████  ░████████░████████
░██    ░██░███         ░██ ░██    ░██░██    ░██░██    ░██░██    ░██
░██    ░██░██     ░███████ ░██    ░██░██    ░██░██    ░██░██    ░██
░██   ░███░██    ░██   ░██ ░███   ░██░██    ░██░██   ░███░███   ░██
 ░█████░██░██     ░█████░██░██░█████ ░██    ░██ ░█████░██░██░█████
       ░██                 ░██
 ░███████                  ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graph
🟩 graphdb
🟩 database
🟩 stable

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: stable — follows semantic versioning from 1.0.

# @leyyo/graphdb

The graph database base of the Leyyo platform for Node.js. A driver (`@leyyo/graphdb-neo4j`,
`@leyyo/graphdb-arango`, ...) creates a named connection; this package gives every connection the
same setup, the same `execute` and the same errors, and puts them into the lifecycle and DI.

```ts
import { Injectable } from '@leyyo/core';
import { InjectGraph, type GraphdbBase } from '@leyyo/graphdb';
import { GRAPHDB_ARANGO_CONFIG, GraphdbArango } from '@leyyo/graphdb-arango';

GraphdbArango.create('social')
  .configure(GRAPHDB_ARANGO_CONFIG) // GRAPHDB_ARANGO_SOCIAL_*, or the options: { url, database, ... }
  .native({ loadBalancingStrategy: 'ROUND_ROBIN' }) // the library's own options
  .attach(); // config checked at start, opens on its first call, closes at shutdown

@Injectable()
class FriendService {
  @InjectGraph('social')
  accessor db!: GraphdbBase;
  @InjectGraph(GraphdbArango, 'social')
  accessor arango!: GraphdbArango; // typed `native`

  async friends(id: string): Promise<unknown[]> {
    const { rows } = await this.db.execute('FOR v IN 1..1 OUTBOUND @id GRAPH "social" RETURN v', {
      id,
    });
    return rows;
  }
}
```

| Member                                               | What it does                                                                                             |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `execute(query, params?)`                            | one query in the database's own language, named parameters; `{ rows }`                                   |
| `getRecord(key)`, `setRecordIf(key, expected, next)` | a small keyed text kept in the database, written atomically only while it holds `expected` (see Records) |
| `ping()`                                             | a trivial query, the health check                                                                        |
| `native`                                             | the library's client, for everything else, once the connection is open                                   |
| `mapError(e, op?)`                                   | turns an error of `native` into the classes below                                                        |
| `graphs.get(name?)`, `graphs.get(Class, name?)`      | the connection of a name, typed by its class                                                             |

Errors: `GraphUnavailableError` (503: the server cannot be reached or the connection broke),
`GraphTimeoutError` (504: one operation timed out), `GraphQuotaError` (429: the server throttled
it or a limit was reached), `GraphConstraintError` and
`GraphConflictError` (409), `GraphAuthenticationError` (500: refused credentials or a missing
grant, a setup problem), `GraphQueryError` and `GraphDatabaseError` for anything else. The
original error is the cause.

## When a connection opens

A graph database only takes the application's calls (its `direction` is `outbound`), so a
connection opens on its first call (`execute`, `transaction`, `getRecord`, `setRecordIf`, `ping`),
not at bootstrap. Until then its driver has loaded no library (neo4j-driver, arangojs, dgraph-js,
gremlin) and made no client; concurrent first calls share one open. **Behaviour change
(2026-12-24):** an open that outlasts the deadline of that shared open (`CONNECTIONS_OPEN_TIMEOUT_MS`
of `@leyyo/core`) is given up through `connect(signal)`: it fails at once with
`GraphUnavailableError`, the next call opens again, and a client that arrives late is closed
(graphdb-t247). Before, every later open waited for the hanging one, up to the driver's own timeout.

- `GraphHost` reads and checks the config of every attached connection at bootstrap, opened or
  not: a missing or wrong key (or a wrong option, `leyyo.graphdb.invalid-option`) stops the start.
- A config reference the driver cannot read is a developer error with core's keys, the same in every
  area: `leyyo.core.config.no-config` when the setup is built (`.attach()`, or the start for a setup
  that is not attached) and the driver has no config, so it takes options only, or its config is not
  a `@Config` class (for a name other than `main`); `leyyo.core.config.wrong-config` when the
  options are read at start and the reference names another driver's config. Both carry `area`
  (`graphdb`) and `name` (the connection) in their params; `wrong-config` adds `expected` and
  `actual`, the two config classes.
- A wrong secret or a server that is down shows on the first call, which fails with the error of
  the open (`GraphUnavailableError` for a server it cannot reach); a required connection tries to
  open again on its next call, an optional one is marked down and opened again in the background
  (see "Optional connections"). After shutdown no call opens it again: it fails with
  `GraphUnavailableError`.
- The health check of an optional connection that has not opened yet is `UP`
  (`connection: idle`) without a ping and never opens it. A required one (the default) is opened by
  its check, so a server that is down reads `DOWN` before the first call (graphdb-t164).
- `.native` before the open throws the developer error `leyyo.graphdb.not-open`: await
  `connection.connect()` first, read it after a call, or make the connection eager.
- The memory graph (`GraphdbMemory`) opens nothing real and loads no library, so it opens at
  bootstrap by default; `eager: false` leaves it for its first call too.
- A connection may be attached later than that: inside a bootstrap or a ready hook of the
  application (a driver chosen by the config, loaded with `await import(...)`), or while the
  application runs. `GraphHost` takes it in as it is attached, nothing to declare: its first call
  opens it, it has its health check and closes at shutdown. During the start its config is checked
  and an eager one opened before the application runs, so a wrong key or an unreachable server still
  stops the start (the `ready` or `verify` hook `GraphHost.connectLate`); while the application runs
  such a failure is logged as an error and the call fails (graphdb-t232 … graphdb-t234).
  `@OnBootstrap({ before: [GraphHost] })` is not needed for it (it works too).
- The migrations and seeds of `@leyyo/graphdb-migrate` that run at start open only the connections
  they have steps for.

An eager connection opens at bootstrap; a required one that cannot open stops the start. Whether
a connection is eager, the first that is set wins:

| Where                                                                                               | Reaches                               |
| --------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `GRAPHDB_EAGER` (`GraphdbConfig`, `GRAPHDB_CONFIG`)                                                 | every graph connection of the process |
| `eager` of its options (`GraphdbOpenOptions`): `.configure({ eager })`, or `GRAPHDB_{DRIVER}_EAGER` | that connection                       |
| the driver's default (`static defaultEager`)                                                        | off; on for the memory graph          |

```ts
GraphdbNeo4j.create().configure(GRAPHDB_NEO4J_CONFIG).attach(); // checked at start, opened by its first call
GraphdbArango.create('social')
  .configure({ ...options, eager: true })
  .attach(); // opened at bootstrap
```

`GRAPHDB_EAGER=true` makes operations open every graph connection at start without a code change;
`GRAPHDB_EAGER=false` leaves every one, the memory graph too, for its first call. A connection
named other than `main` reads its own key, `GRAPHDB_{DRIVER}_{NAME}_EAGER`
(`GRAPHDB_NEO4J_SOCIAL_EAGER`). `connection.$leyyo.isEager()` tells what was decided, once the
config is loaded.

### Connection scope

`connectionScope` of `GraphdbOpenOptions` (`GraphdbConnectionScope`), which the options of every
driver and of the memory graph extend, says how long the client lives: `process` (the default) opens
it once (at bootstrap when a connection is eager, else on its first call) and shares it with every
call until shutdown, so `native` is one object for the process. `request` is for runtimes that
forbid reusing a socket across requests (Cloudflare Workers): one client per request, so `native`
belongs to the request that reads it and is never kept in a field or across requests.
`connection.connectionScope` tells the scope, once the config is loaded for a connection that reads
its config.

- It is given in code only (`.configure({ connectionScope })`): no driver config reads it, since it
  follows the runtime, not the deployment.
- Every driver runs `process` only today (Neo4j, Memgraph, ArangoDB, ArcadeDB, Dgraph, Gremlin,
  Neptune and the memory graph). `request` on one is the developer error
  `leyyo.graphdb.unsupported-scope`, never ignored: at `.attach()` for options in code, or at start
  when a driver turns the values of its config into options that ask for it (graphdb-t169). A driver that runs per
  request adds `request` to its `connectionScopes`.
- The scope does not change when a connection opens: a `process` connection is still left for its
  first call unless it is eager.
- A connection of the `request` scope never opens at start, also on a driver that opens at start by
  default: `eager: true` in its options, or `GRAPHDB_{DRIVER}_EAGER` in its driver's config, is the
  developer error `leyyo.graphdb.eager-request`, at `.attach()` for options in code or at start for
  a config, and `GRAPHDB_EAGER=true` fails the start with it too while such a connection is
  attached (graphdb-t170).

## Transactions

```ts
const total = await graphs.get('main').transaction(async (tx) => {
  await tx.execute('CREATE (:Order { id: $id })', { id: 7 });
  await tx.execute('MATCH (o:Order { id: $id }) SET o.paid = true', { id: 7 });
  return 7;
});
```

The queries of `tx.execute` are committed when the work ends, rolled back when it throws; the
work's error comes out as it is, a failure of the database mapped like the errors of `execute`. ArangoDB names the collections it writes
(`transaction(work, { write: ['orders'] })`). Neo4j, Memgraph, ArangoDB and ArcadeDB have them,
Gremlin on a graph that has them (a session of its own); Dgraph, Neptune and a Gremlin graph
without them (TinkerGraph) refuse with `leyyo.graphdb.no-transactions` (see `docs/design.md`
section 7).

## Streams

```ts
for await (const stop of graphs.get('main').stream<Stop>('MATCH (s:Stop) RETURN s.no AS no')) {
  await index.add(stop);
}
```

`stream(query, params?)` gives the rows of an answer too large to hold at once, one by one. The
driver reads `streamBatchRows` rows from the server at a time (1000 by default, `0` leaves it to
the library) and asks for more only when the loop does. Nothing runs before the first row is asked
for. Breaking off the loop, an error in it or the last row gives the session or cursor back; a
reader that takes no row for `streamIdleTimeoutMs` (60 seconds by default, `0` turns it off) loses
the stream and its next read is `GraphTimeoutError`. A failed read is mapped like an error of
`execute`, with `op: 'stream'`, and a stream is one `stream` operation in the metrics.
`tx.stream(...)` reads inside a transaction.

| Driver          | `stream`                                                                                 |
| --------------- | ---------------------------------------------------------------------------------------- |
| Neo4j, Memgraph | batches pulled as the loop reads (`fetchSize`); `queryTimeoutMs` runs until the last row |
| ArangoDB        | a streaming cursor read batch by batch (`batchSize`), killed when the loop leaves        |
| Gremlin         | batches as the server sends them (`batchSize`); a slow reader does not slow the server   |
| ArcadeDB        | the answer read whole, its rows one by one                                               |
| Neptune         | the answer read whole, its rows one by one                                               |
| Dgraph          | the answer read whole: one row                                                           |
| Memory graph    | refused, as `execute` is (`leyyo.graphdb.memory.no-query`)                               |

See `docs/design.md` section 13.

## Records

`getRecord(key)` and `setRecordIf(key, expected, next)` keep small texts by key in the database
itself, for leases and locks across processes (the lease of `@leyyo/graphdb-migrate`): a write (or a
removal, with `next` `undefined`) happens only while the record holds `expected` (`undefined`: while
it is missing), atomically, so two processes that read the same value never both write (graphdb-t52, graphdb-t55). A conflict
of the database is `false`, as a value that differs is.

| Database                 | Where                                      | How                                                        |
| ------------------------ | ------------------------------------------ | ---------------------------------------------------------- |
| Neo4j, Memgraph, Neptune | `(:LeyyoRecord {key, value})`              | a unique constraint; the node's write lock, then the check |
| ArangoDB                 | collection `leyyo_graphdb_records`, `_key` | an insert; one `UPDATE` / `REMOVE` filtered on the value   |
| ArcadeDB                 | type `LeyyoRecord`, unique index on key    | an `INSERT`; `UPDATE` / `DELETE ... WHERE value = :v`      |
| Dgraph                   | `@upsert` index on the key                 | an upsert block with a conditional mutation                |
| Gremlin                  | vertex `LeyyoRecord`                       | a transaction; refused without one (`no-compare-and-set`)  |
| memory                   | in the process                             |                                                            |

Keys are plain text: letters, digits and `:._-`, at most 200 characters
(`leyyo.graphdb.invalid-record-key`).

## Hooks

The application attaches hooks that are told when a connection opens and closes (`docs/hooks.md`
of leyyo/common-mono):

```ts
graphs.hook({ opened: (e) => registry.add(e), closed: (e) => registry.remove(e) }); // a GraphdbHook
graphs.hook(httpHookTransport(client), { digestKey: { id: 'k1', secret } }); // or a transport
```

- `opened` (channel `graphdb.opened`), after a connection opened: `area` (`graphdb`), `tech`, `name`,
  the driver class, how `.configure(...)` was given (and the config's FQN, prefix and key sources),
  the resolved options in `fields`, `omitted`, `hasNative` and `openedAt`. A `@Secret()` field of
  the driver's config goes out as an HMAC-SHA256 digest with the `digestKey`, never in clear;
  without a key it is left out and named in `omitted`, as objects only code gives are (common-t682, common-t683).
- `closed` (channel `graphdb.closed`), after it closed: `area`, `tech`, `name`, `closedAt` and
  `openMs`.
- Hooks run after the work, never awaited by it; a failing hook is logged and dropped (common-t678, test-t32). Nothing is
  built while no hook is attached. Only the application attaches (`attachGuard`). Memory
  connections report too.

A hook is attached at three levels (`docs/hooks.md` of leyyo/common-mono, section 1.1):

| Level             | Call                                                            | Reaches                        |
| ----------------- | --------------------------------------------------------------- | ------------------------------ |
| every data source | `sourceHooks.hook(h, { override? })` of `@leyyo/core`           | every connection of every area |
| this area         | `graphs.hook(h, { override? })`                                 | every graph connection         |
| one connection    | `GraphdbNeo4j.create('social').configure(...).hook(h).attach()` | that connection only           |

- A connection without hooks of its own sends to every default (every data source, then `graphs`).
- A connection with hooks of its own sends only to them; `.hook(...)` may be called several times
  on a setup, each call adds a hook.
- A default attached with `override: true` takes the events also of connections with hooks of
  their own, and their own hooks are skipped then.

## Optional connections

Every connection is required: an eager one that cannot open at bootstrap stops the start, and one
that opens on its first call fails that call. A connection the application can run without says
so where it is defined:

```ts
GraphdbNeo4j.named('recommendations').configure(RECOMMENDATIONS_CONFIG).optional();
```

When it cannot open, it is logged once as down (`connections` of `@leyyo/core`) and tried again
in the background; its operations fail at once with `GraphUnavailableError` until it is back,
logged once too. An operation that fails with `GraphUnavailableError` marks it down the same way;
`GraphTimeoutError`, `GraphQuotaError`, `GraphAuthenticationError` and the others fail that call only, and an error
of the work of a transaction never marks it down (graphdb-t74).
Its health check shows `required: false`, and `usedBy` lists the classes that inject it
(`@InjectGraph`).

## Health and metrics

`GraphHost` registers a non-critical health check per connection, `graphdb-<name>` (`ping()`; `UP`
and idle until an optional connection opens, while a required one is opened by the check), in
`healthChecks` of `@leyyo/core`, and `graphdbMetrics` measures the operations through
`metricFactory` of `@leyyo/core`, creating its metrics at their first use:

| Metric                               | Labels                       |
| ------------------------------------ | ---------------------------- |
| `graphdb_operations_total`           | `connection`, `op`, `result` |
| `graphdb_operation_duration_seconds` | `connection`, `op`           |

`op` is `connect`, `execute`, `stream` (one per stream, however many rows), `transaction`,
`get-record`, `set-record` or `ping` (the health check, kept apart from `execute`); `result` is
`ok`, `conflict` (`GraphConflictError` or `GraphConstraintError`) or `error`. They are measured in
the base, so every driver has them. The labels never hold the query, its parameters, node ids or
graph labels (graphdb-t87).

The package never depends on `@leyyo/app-infra`: when the application imports it, it plugs
itself into these contracts, runs the checks and serves the metrics; without it nothing is checked
or measured (test-t26, test-t41). A test plugs the recorder of `testTool.infra()` (`@leyyo/core/testing`) instead.

## Testing

Every driver is `Graphdb{Driver}` and extends `GraphdbBase`; its setup takes one `.configure(...)`
(the options, or the config's token, class or an arrow returning it, read at bootstrap), an
optional `.native(...)` with the library's own options, and `.attach()`. The name is `main` without
one; another name reads `GRAPHDB_{DRIVER}_{NAME}_*`. The server's options are the same for every
driver (`GraphdbServerOptions`: `url`, `database`, `user`, `password`, `pool`, `connectTimeoutMs`,
`eager` and `connectionScope` (from `GraphdbOpenOptions`), `queryTimeoutMs`; 5 minutes by default, `0` turns it off, and it bounds opening the connection
too), and a driver's config extends `GraphdbServerConfig` (`GRAPHDB_{DRIVER}_URL`, ...). A time
limit is a whole number of milliseconds from `0` to 2147483647; another value (a negative, a
fraction, `NaN`) is refused with the DeveloperError `leyyo.graphdb.invalid-option` when the options
are read. Where the server keeps the query limit itself (Neo4j, Memgraph, ArangoDB `maxRuntime`,
Gremlin `evaluationTimeout`, Dgraph's gRPC deadline), the client waits that long and a grace
(`clientTimeoutOf`: 5 %, at least 1 second) so the server's own stop comes first and no query is
left running after the client gave up. An ok answer of `graphHttp` that is no JSON object (a page
of a proxy) fails like a failed answer (`GraphDatabaseError`), never as no rows (graphdb-t39,
graphdb-t150).

Every driver reports its connection to the transport policy of `@leyyo/core` (`transportPolicy`,
common-1660) through `checkTransport(options, { tls, hasCredentials, setting })`, with options in
code at attach and with a config in `toOptions`: off loopback a connection goes with TLS and the
certificate verified, unless it has `insecure: { reason }` (`GraphdbServerOptions.insecure`,
`GRAPHDB_{DRIVER}_INSECURE_REASON` of `GraphdbServerConfig`). Each driver's README says what that
means for its schemes and options.

What drivers share lives in the base: `warnOverridden(native, leyyo)` and `warnPoolUnused(options)`
of `GraphdbBase` log the settings a driver takes over from `.native(...)` or does not use, and
`graphHttp.client({ name, baseUrl, insecure, basicAuth, signer, timeoutMs }).post({ path, headers,
body, signal, mapError, failureOf })` sends the JSON requests of a driver whose client speaks HTTP
itself (ArcadeDB, Neptune) through an `HttpClient` of `@leyyo/http`, made on the first request, on
the provider of the `http-client` area: timeout, body read and errors mapped in one place. The
client is `external` and gives an error status back as it is (`shouldReturnErrorStatus`), so
`failureOf` maps the database's own answer. The answer is read as it comes (`stream`) and parsed
here, so integers beyond 2^53 stay exact (`HttpClient` would round them). A timeout
(`HttpClientTimeoutError`) is `GraphTimeoutError`, a failed or broken connection
`GraphUnavailableError`.

**Breaking (2026-12-18, graphdb-207):** `graphHttp.post(request)` and the class value `GraphHttp`
are gone; a driver makes its client once with `graphHttp.client(options)` and posts a `path`
below its `baseUrl`, never a full `url`, and never an `Authorization` header (`basicAuth` or
`signer` instead). `@leyyo/http` 2.0.64 or later.

**Breaking (2026-11-16):** `graphHttp` no longer calls `fetch`; the application attaches a provider
of the `http-client` area (`FetchProvider.create().attach()` of `@leyyo/http-fetch`, or another
one), and `@leyyo/http` is an optional peer dependency, needed by the drivers that speak HTTP.
Without a provider a request fails with the `DeveloperError` `leyyo.graphdb.http.missing-provider`.
`GraphHttpAnswer` holds `status` and `headers` (lowercase names) instead of the `Response` of
`fetch`.

`@leyyo/graphdb/testing` has `GraphdbMemory` (for tests of code that uses a graph database),
and `graphSuite` (of `@leyyo/graphdb-testing`), the tests every driver passes (the memory graph passes them too). A driver's
tests read their server from its keys with `testTool.envOf('GRAPHDB_NEO4J')` of
`@leyyo/core/testing`, and a fake HTTP server is `vitestKit.httpServer(...)` of `@leyyo/test`.

```ts
import { GraphdbMemory } from '@leyyo/graphdb/testing';

const social = GraphdbMemory.create('social').configure({}).attach(); // no server
await social.connect(); // or GraphHost at bootstrap: the memory graph is eager by default

const graph = social.native; // a MemoryGraph
graph.addUnique('Person', 'email');
const ada = graph.addNode('Person', { name: 'Ada', email: 'ada@example.com' });
const bob = graph.addNode(['Person', 'Admin'], { name: 'Bob' });
graph.addEdge('KNOWS', ada.id, bob.id, { since: 2020 });

graph.findNodes({ label: 'Person', where: { name: 'Ada' } });
graph.neighbors(ada.id, { type: 'KNOWS', direction: 'out' }); // 'out', 'in' or 'both'
graph.traverse(ada.id, { maxDepth: 3 }); // nearest first, each node once
graph.shortestPath(ada.id, bob.id); // the nodes of the path, or undefined
```

Its options (`GraphdbMemoryOptions`, the same as `GraphdbOpenOptions`) say only when it opens and
its connection scope (`process` only, see "Connection scope"): `{}` opens it at bootstrap,
`{ eager: false }` leaves it for its first call (a `ping`, ...), and `.native` before then throws
`leyyo.graphdb.not-open`.

What the memory graph covers: nodes with labels and properties, edges with a type and properties
(add, find, update, remove; removing a node removes its edges), unique constraints of a label and
a property (`GraphConstraintError`), neighbors, traversals to a depth and shortest paths over
edge types and directions. Properties are matched by deep equality; every node and edge it gives
is a copy. It runs **no query language**: `execute` refuses every query with a `DeveloperError`
(`leyyo.graphdb.memory.no-query`), so code under test that runs Cypher, AQL or Gremlin needs the
real database (the URLs in `CONTRIBUTING.md`). No transactions, indexes other than unique ones,
or persistence: the graph lives as long as the connection object.

<!-- lists:start -->

## Environment variables

| Key             | Type                 | Default    | Secret | Aliases |
| --------------- | -------------------- | ---------- | ------ | ------- |
| `GRAPHDB_EAGER` | boolean \| undefined | (optional) |        |         |

`GraphdbConfig` (`GRAPHDB_CONFIG`): `true` opens every graph connection at start, `false` leaves every one for its first call; it wins over the `eager` of each connection (`GRAPHDB_{DRIVER}_EAGER`, `.configure(...)`).

## Errors

The error classes the package defines.

| Error                      | Status | Extends                   | Message                                                                           |
| -------------------------- | ------ | ------------------------- | --------------------------------------------------------------------------------- |
| `GraphAuthenticationError` | 500    | `BaseError`               | Graph database {{connection}} refused the credentials or a grant ({{op}})         |
| `GraphConflictError`       | 409    | `ConflictError`           | Graph database {{connection}} stopped the query for a conflict ({{op}})           |
| `GraphConstraintError`     | 409    | `ConflictError`           | Graph database {{connection}} rejected the query: a constraint failed ({{op}})    |
| `GraphDatabaseError`       | 500    | `BaseError`               | Graph database {{connection}} failed ({{op}})                                     |
| `GraphQueryError`          | 500    | `BaseError`               | Graph database {{connection}} could not run the query ({{op}})                    |
| `GraphQuotaError`          | 429    | `TooManyRequestsError`    | Graph database {{connection}} refused the operation: a limit was reached ({{op}}) |
| `GraphTimeoutError`        | 504    | `GatewayTimeoutError`     | Graph database {{connection}} did not finish the operation in time ({{op}})       |
| `GraphUnavailableError`    | 503    | `ServiceUnavailableError` | Graph database {{connection}} is unavailable ({{op}})                             |

## Developer error codes

The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                                  | Message                                                                             |
| ------------------------------------- | ----------------------------------------------------------------------------------- |
| `leyyo.graphdb.duplicate-name`        | A graph connection of this name is already attached                                 |
| `leyyo.graphdb.eager-request`         | \<driver> (\<name>) opens a client per request and cannot open at start (\<given>)  |
| `leyyo.graphdb.http.missing-provider` | The graph database speaks HTTP, but no provider of the http-client area is attached |
| `leyyo.graphdb.invalid-name`          | A graph connection name is kebab-case                                               |
| `leyyo.graphdb.invalid-option`        | A limit of a graph connection is a whole number from 0 to its maximum               |
| `leyyo.graphdb.invalid-record-key`    | Invalid record key: \<key>                                                          |
| `leyyo.graphdb.memory.no-query`       | The memory graph runs no query language; use its native MemoryGraph                 |
| `leyyo.graphdb.missing-options`       | A graph setup needs .configure(...) before .attach()                                |
| `leyyo.graphdb.missing-password`      | A graph connection with a user needs its password                                   |
| `leyyo.graphdb.no-transactions`       | \<tech> (\<name>) runs no transactions                                              |
| `leyyo.graphdb.not-found`             | No graph connection of this name                                                    |
| `leyyo.graphdb.not-open`              | The native client exists once the connection is open                                |
| `leyyo.graphdb.transaction-ended`     | A query ran after the transaction of \<name> ended                                  |
| `leyyo.graphdb.unsupported-scope`     | \<driver> (\<name>) does not run with the connection scope \<scope>                 |
| `leyyo.graphdb.wrong-class`           | The graph connection of this name is of another class                               |

## Literals

| Type                                              | List                          | Values               |
| ------------------------------------------------- | ----------------------------- | -------------------- |
| `GraphdbConnectionScope`                          | `GraphdbConnectionScopeItems` | `process`, `request` |
| `MemoryDirection` (from `@leyyo/graphdb/testing`) | `MemoryDirectionItems`        | `out`, `in`, `both`  |

<!-- lists:end -->
