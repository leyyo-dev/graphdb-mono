# Use cases

The reasons behind features, written down when they were decided, so the examples, the tutorials
and the getting-started guide (Phase 6 of `todo.md` in leyyo/common-mono) can tell the story behind
each API. One section per feature: the situation, what NestJS does, what Leyyo offers, what it
brings and why it is shaped this way.

## Seven graph databases, one setup and one lifecycle (2026-11-07)

**Situation.** A team keeps its social graph in Neo4j, a second product runs on ArangoDB, and a
data team wants to try Neptune. Every library connects in its own way (Bolt, gRPC, HTTP,
WebSocket), reads its own options, opens and closes on its own, and nothing in the application
knows when they are ready.

**In NestJS.** There is no official graph package. For Neo4j there are community modules
(`nest-neo4j` and similar); for ArangoDB, Dgraph, ArcadeDB, Neptune or Gremlin the team writes a
custom provider around the library by hand, with its own `onModuleInit` / `onApplicationShutdown`,
its own config keys and its own injection token. Each database ends up set up differently.

**What Leyyo offers.** One setup chain for every driver (`create(name?)`, `.configure(...)`,
optional `.native(...)`, `.attach()`), checked at bootstrap, opened on its first call (at
bootstrap when it is eager) and closed at shutdown by `GraphHost`, and injected lazily by name and,
when needed, by class:

```ts
import { Injectable } from '@leyyo/core';
import { InjectGraph, type GraphdbBase } from '@leyyo/graphdb';
import { GraphdbArango } from '@leyyo/graphdb-arango';
import { GRAPHDB_NEO4J_CONFIG, GraphdbNeo4j } from '@leyyo/graphdb-neo4j';

GraphdbNeo4j.create().configure(GRAPHDB_NEO4J_CONFIG).attach(); // GRAPHDB_NEO4J_*
GraphdbArango.create('social').configure({ url, database: 'social', user, password }).attach();

@Injectable()
class FriendService {
  @InjectGraph()
  accessor graph!: GraphdbBase;
  @InjectGraph(GraphdbArango, 'social')
  accessor social!: GraphdbArango; // native: arangojs

  async friendsOf(id: string): Promise<{ name: string }[]> {
    const query = 'MATCH (:User { id: $id })-[:FRIEND]->(f) RETURN f.name AS name';
    return (await this.graph.execute<{ name: string }>(query, { id })).rows;
  }
}
```

**What it brings.**

- Neo4j, Memgraph, Dgraph, ArangoDB, ArcadeDB, Neptune and any Gremlin Server (JanusGraph,
  TinkerGraph, Cosmos DB) are set up the same way; learning one driver is learning all of them.
- A wrong config stops the start; an eager connection that cannot open stops it too, instead of
  failing on the first request.
- A shutdown closes every connection, also one still opening, and a failed close never keeps the
  others open.
- Another named connection reads its own keys (`GRAPHDB_NEO4J_REPORTS_*`) with no extra code.

**Why it is shaped this way.** There is no common graph API (`addNode`, `neighbors`, ...): every
database keeps its own language (Cypher, AQL, DQL, Gremlin, ArcadeDB SQL), run through
`execute(query, params)` with its own parameter form, and everything else goes through `native`,
the library's own client. A shared API would have been the weakest of seven languages (decision
2 of `design.md`). Memgraph builds on the Neo4j driver, so one copy of `neo4j-driver` serves
both.

**graphdb-u10**

## One set of errors for every graph library (2026-11-07)

**Situation.** `neo4j-driver` throws `Neo4jError` with codes like
`Neo.ClientError.Schema.ConstraintValidationFailed`, arangojs an `ArangoError` with a numeric
`errorNum`, Gremlin Server a status code, Neptune a JSON `code`. A service that wants to answer a
duplicate with 409 and an outage with 503 writes a different `catch` for each.

**In NestJS.** Library errors pass through as they are; an exception filter per library maps them
by hand, and a 500 is what the client sees when a mapping is missing.

**What Leyyo offers.** Every driver maps its library's errors to eight classes of `@leyyo/graphdb`,
each extending a status class of `@leyyo/core`, with the original error as `cause`:

```ts
import { GraphConstraintError, GraphUnavailableError } from '@leyyo/graphdb';

try {
  await graph.execute('CREATE (:User { email: $email })', { email });
} catch (e) {
  if (e instanceof GraphConstraintError) throw new EmailTakenError({ email }); // a 409 anyway
  throw e;
}
```

`GraphUnavailableError` (503), `GraphAuthenticationError`, `GraphTimeoutError` (504),
`GraphQuotaError` (429), `GraphConstraintError` and `GraphConflictError` (409), `GraphQueryError`
and `GraphDatabaseError`. Errors thrown by calls on `native` are turned into the same classes with
`graph.mapError(e)`.

**What it brings.**

- One `catch` works on every database; switching from Neo4j to Memgraph changes no error handling.
- The HTTP status is right without a filter: a broken connection is 503, a timeout 504, throttling
  429, a constraint 409.
- Only `GraphUnavailableError` marks an optional connection down; a refused grant or a throttled
  query fails only that call.
- The params carry the connection name and the operation, never the query parameters, so logs
  hold no user data.

**Why it is shaped this way.** Errors are told apart by class, never by a code (`err.1.1`).
Throttling is a 429 in every Leyyo package (decision 13), never a timeout, so retries and alerts
read it the same way everywhere.

**graphdb-u11**

## Transactions in one shape (2026-11-11)

**Situation.** Moving an edge from one node to another takes two queries that must both happen or
neither. Each library opens a transaction differently: a Neo4j session, an ArangoDB stream
transaction with its collections declared up front, an ArcadeDB HTTP session, a Gremlin session
client.

**In NestJS.** Nothing for graphs; `@Transactional` style helpers exist for TypeORM and Prisma
only. The team writes begin, commit and rollback per library.

**What Leyyo offers.** `transaction(work, options?)`: the queries of `tx.execute` are committed
when `work` ends and rolled back when it throws, and the error comes out as it was thrown.

```ts
await social.transaction(
  async (tx) => {
    await tx.execute('REMOVE { _key: @key } IN follows', { key });
    await tx.execute('INSERT { _from: @from, _to: @to } INTO follows', { from, to });
  },
  { write: ['follows'] }, // ArangoDB declares the collections it writes
);
```

**What it brings.**

- The same code shape on Neo4j, Memgraph, ArangoDB, ArcadeDB and Gremlin.
- A database without transactions (Neptune over HTTP, TinkerGraph, Dgraph today) refuses with the
  developer error `leyyo.graphdb.no-transactions` instead of silently running the queries one by
  one.
- A query run after the work ended is a developer error (`leyyo.graphdb.transaction-ended`), so a
  forgotten `await` is found at once.
- An error of the work never marks the connection down; only the database's own failures do.

**graphdb-u12**

## A shared suite every driver passes, and a memory graph for tests (2026-11-07)

**Situation.** Seven drivers written against seven libraries drift: one returns integers as
objects, another maps a timeout to the wrong class. A team that tests its own service needs a
graph without starting a container.

**In NestJS.** No shared contract exists between graph modules. For tests a team mocks the driver
or starts a real database.

**What Leyyo offers.** `graphSuite` of `@leyyo/graphdb-testing` runs the same tests (setup checks,
the pool, `execute` with parameters, transactions, every error class) on every driver; the driver
only gives its queries in its own language. `GraphdbMemory` is a graph in memory whose `native`
is a `MemoryGraph` with nodes, edges, unique constraints, `neighbors`, `traverse` and
`shortestPath`.

```ts
import { graphSuite } from '@leyyo/graphdb-testing';

graphSuite(2, {
  attach: (name) => GraphdbArango.create(name).configure(server).attach(),
  dialect: {
    insert: async (db, scope, row) => {
      await db.execute('INSERT { _key: TO_STRING(@id), id: @id, name: @name } INTO @@c', {
        '@c': scope,
        ...row,
      });
    },
    // prepare, cleanup, selectAll, rename, wrong, hasConstraints, transaction ...
  },
});
```

**What it brings.**

- Every driver behaves the same where it matters; a new driver is done when the suite passes.
- A driver's suite runs when its server is set (`GRAPHDB_{DRIVER}_URL`) and is skipped otherwise,
  so the repository's tests run on any machine.
- Service tests can use `GraphdbMemory` for code that works on `native` graph operations, with no
  container.

**Why it is shaped this way.** The memory graph runs no query language, since the drivers share
none: its `execute` refuses every query with a developer error. It is the data structure for tests,
not a fake Cypher engine (decision 10).

**graphdb-u13**

## AWS Neptune with IAM (2026-11-07)

**Situation.** Neptune with IAM authentication expects every openCypher request signed with SigV4,
with credentials from the AWS default chain. `neo4j-driver` cannot sign requests.

**In NestJS.** No package; the team signs HTTPS requests by hand with `@smithy/signature-v4` or
`aws4`, and maps Neptune's JSON errors by hand.

**What Leyyo offers.** `@leyyo/graphdb-neptune` sends openCypher over HTTPS, signed when `isIam`
is on, through an `HttpClient` of `@leyyo/http` on the provider the application attached:

```ts
import { GraphdbNeptune } from '@leyyo/graphdb-neptune';

GraphdbNeptune.create().configure({ url, isIam: true, region: 'eu-west-1' }).attach();
```

**What it brings.**

- Credentials as every Leyyo AWS driver takes them (`@leyyo/cloud-aws`, 2026-11-22): keys, a
  profile, an assumed role or a web identity token file in the config, the AWS SDK's default chain
  without them, or a `credentials` provider function in the options.
- Neptune's `ThrottlingException` is a `GraphQuotaError`, its timeouts a `GraphTimeoutError`, like
  every other driver.
- The requests go through the application's HTTP provider, so its proxy, TLS and timeouts apply.
- They go through `HttpClient` (graphdb-207, 2026-12-18): counted in the `http_client_*` metrics
  as `graphdb-neptune.{connection}`, the call's context kept from AWS, and Neptune's error answer
  read as it is, so its `code` decides the error class, never the status alone (graphdb-t142,
  graphdb-t214).

**Status.** Tested only against a fake server so far; the suite has not run on a real cluster
(todo [1], `acc`). Gremlin on Neptune works through `@leyyo/graphdb-gremlin` without IAM; signing
its WebSocket handshake is planned (todo [3], `acc`).

**graphdb-u14**

## Neo4j integers read whole (2026-11-16)

**Situation.** Neo4j stores 64-bit integers. `neo4j-driver` returns them as `Integer` objects by
default, so `row.count + 1` fails; with `disableLosslessIntegers` it returns plain numbers and
silently loses the digits of large ids. On the way in, a JS number goes out as a float, and
`LIMIT $n` refuses it.

**In NestJS.** Every team meets this and writes a `toNumber()` helper, or turns lossless integers
off and accepts the risk.

**What Leyyo offers.** Rows hold a safe integer as a number and a larger one as the string of its
digits (as the Dgraph driver does); a safe integer parameter is sent as an `Integer`.
`.native({ disableLosslessIntegers: false })` keeps neo4j's `Integer` for who wants it.

**What it brings.**

- `LIMIT $n` and arithmetic on counts just work.
- No silent loss of digits in large ids.

**graphdb-u15**

## Health checks, metrics and hooks per connection (2026-11-07, 2026-11-16)

**Situation.** Operations want to see each graph connection on the health page and in Prometheus,
and a platform team wants to know when a connection opens or closes.

**In NestJS.** `@nestjs/terminus` has indicators for a few databases, not for graphs; a custom
indicator and Prometheus counters are written per connection.

**What Leyyo offers.** Every connection gets a non-critical health check `graphdb-<name>` and the
metrics `graphdb_operations_total{connection, op, result}` and
`graphdb_operation_duration_seconds{connection, op}`, measured in the base, so every driver has
them. `graphs.hook(hookOrTransport)` tells a hook or a transport when a connection opened or
closed (`graphdb.opened`, `graphdb.closed`), with the secrets of the config as digests.

**What it brings.**

- Nothing to write per driver or per connection; `@leyyo/app-infra` exposes them when imported.
- The labels never hold a query, its parameters or node ids, so the metrics stay small and safe.

**graphdb-u16**

## Dgraph writes in `execute` and its transactions (2026-12-18)

**Situation.** Velo's rider graph on Dgraph takes a new rider only when the e-mail is free, and
links a rider to the stations of a trip in one go; with read-only queries in `execute`, every write
was a `Request` of dgraph-js built by hand on `native`.

**In NestJS.** dgraph-js by hand: a `Request` with its query, a `Mutation` with its condition and
N-Quads, `newTxn()`, `commit` and `discard`.

**What Leyyo offers.** `execute` runs an upsert block or a mutation block as Dgraph's `/mutate`
takes them, committed at once, the uids of its new nodes in its row; `transaction` runs queries
and writes in one transaction of Dgraph, committed together, discarded when the work throws.

**What it brings.** Dgraph joins the transaction shape of the other drivers and the shared graph
suite's write and transaction tests.

**graphdb-u17** graphdb-t208, graphdb-t209, graphdb-t210, graphdb-t47, graphdb-t48

## Large answers as streams (2026-12-23)

**Situation.** Velo exports every stop of a region's routes for the night's reindex: millions of
rows. `execute` collects every row of an answer into `rows`, so the export holds it all in memory,
and each library streams differently (the async iterator of a Neo4j result, the batches of an
ArangoDB cursor, a readable of Gremlin).

**In NestJS.** Nothing for graphs. The team writes the session, the cursor and their cleanup per
library, and a `break` that forgets to close the session leaks it.

**What Leyyo offers.** `stream(query, params?)`, an `AsyncIterable` of rows, like `stream` of
`@leyyo/sql`:

```ts
for await (const stop of routes.stream<Stop>('MATCH (s:Stop) RETURN s.no AS no, s.at AS at')) {
  await index.add(stop);
}
```

**What it brings.**

- The driver reads `streamBatchRows` rows at a time (1000 by default) and asks for more only when
  the loop does, so memory stays at one batch and a slow reader slows the server (Neo4j, Memgraph,
  ArangoDB).
- The same code on every driver: a database that answers whole (ArcadeDB, Neptune, Dgraph) is read
  whole and gives its rows one by one.
- One `stream` operation in the metrics however many rows; a failed read is the same error class
  as for `execute`, with `op: 'stream'`.

**graphdb-u18** graphdb-t216, graphdb-t218, graphdb-t221, graphdb-t222, graphdb-t223,
graphdb-t225, graphdb-t227, graphdb-t228, graphdb-t229

## A stream that gives its session back (2026-12-23)

**Situation.** The export stops at the first stop that fails its check, or the HTTP client that
asked for it goes away and the loop never runs again. Either way the session or cursor of the
query must not stay open.

**In NestJS.** Hand-written `try` / `finally` around each library's cursor; nothing notices a
reader that just stops.

**What Leyyo offers.** Breaking off the loop (or an error in it) ends the query and gives the
session back; a reader that takes no row for `streamIdleTimeoutMs` (60 s by default) loses the
stream, and its next read is `GraphTimeoutError`.

**What it brings.**

- No leaked sessions after `break`, `return` or a `throw` in the loop.
- A reader that vanished frees the session within the idle limit, and the connection is not
  marked down for it.

**graphdb-u230** graphdb-t217, graphdb-t219, graphdb-t224

## A stream inside a transaction (2026-12-23)

**Situation.** A dispatcher moves every parcel of a closed depot to another one: it reads the
parcels as a stream and writes each move, all or nothing.

**What Leyyo offers.** `tx.stream(query, params?)` reads inside the transaction, next to
`tx.execute`:

```ts
await graph.transaction(async (tx) => {
  for await (const parcel of tx.stream<Parcel>(
    'MATCH (p:Parcel {depot: $from}) RETURN p.id AS id',
    { from },
  )) {
    await tx.execute('MATCH (p:Parcel {id: $id}) SET p.depot = $to', { id: parcel.id, to });
  }
});
```

**What it brings.**

- The stream reads what the transaction reads; a read after the work ended is the developer error
  `leyyo.graphdb.transaction-ended`.
- A driver whose transaction has no stream of its own reads whole, so the code stays the same.

**graphdb-u231** graphdb-t220, graphdb-t226

## Locks across processes in the graph: `getRecord` and `setRecordIf` (2026-11-20)

**Situation.** Velo's recommendation graph recomputes "bought together" edges every night in one
of its pods, and its migrations run in one pod at start. The lock must live in the graph database
the service already has, whichever it is.

**In NestJS.** Nothing of its own: a Redis lock beside the database, or a hand-written query per
database that is easy to get wrong under concurrency (a `MATCH ... SET` without a lock in Neo4j
loses updates).

**What Leyyo offers.** `getRecord(key)` and `setRecordIf(key, expected, next)` on every graph
connection: a small keyed text written only while it holds the expected value, atomically, in each
database's own way (a unique constraint and the node's write lock in Cypher, a single-document
update in AQL, an upsert block in Dgraph, `UPDATE ... WHERE` in ArcadeDB, a transaction in Gremlin).

**What it brings.** One lock for seven databases, tested by one shared suite against their servers;
the history of `@leyyo/graphdb-migrate` is written with it. A Gremlin Server without transactions refuses
it plainly (`leyyo.graphdb.no-compare-and-set`) instead of pretending.

**graphdb-u19**

## Migrations and seeds of a graph database: `@leyyo/graphdb-migrate` (2026-11-20)

**Situation.** The catalog graph needs a unique constraint on brands, an index on product names and
demo data in the test environment, shipped with the code and run once.

**In NestJS.** neo4j-migrations (Java) or hand-written startup scripts; nothing for ArangoDB,
Dgraph or Gremlin.

**What Leyyo offers.** `graphdbMigrations.define(...)` and files in the database's own language
(`.cypher`, `.aql`, ArcadeDB `.sql`, `.dql`, `.gremlin`, checksummed), the history in a record, the lock
on `@leyyo/lock` (`migrateLock`), `leyyo migrate graphdb --neo4j`, `GRAPHDB_MIGRATE_ON_START` (`leyyo start --migrate`).
At start they open only the connections they have steps for.

**What it brings.** The rules of the SQL, document and wide column migrations, one engine
(`@leyyo/migrate`); constraints and indexes shipped with the code on seven databases. A pod that
does not run them reads the history at start without the lock and warns when it holds a step the
code lacks (a pod of an older image on a newer schema; 2026-12-18, `GRAPHDB_MIGRATE_SHOULD_CHECK`).

**Why it is shaped this way.** Files in each database's own language (the user, 2026-11-20): a
common format would be a language of its own. The history (and the lease it had until 2026-12-02) needed an
atomic write the base did not have, so every driver got one in its own language.

**graphdb-u20** graphdb-t215

## A graph connection that opens on its first call (2026-11-27)

**Situation.** A service attaches a Neo4j connection for its recommendations and an ArangoDB one
that only an admin report reads. Its pods start often (autoscaling, deploys), and every start loads
neo4j-driver and arangojs, connects to both servers and waits for them, though most pods never run
the report before they are replaced. A CLI task of the same image pays the same to run one query.

**In NestJS.** A graph client made in a custom provider's factory or in `onModuleInit` is loaded
with the module and connects when the module starts; the community Neo4j modules do the same.
Opening late means writing the lazy client by hand, per provider.

**What Leyyo offers.** A graph connection opens on its first call (`execute`, `transaction`, a
record, a ping); its config is still read and checked at start, so a missing key stops the start.
The driver loads its library only when the connection opens, and keeps it out of its main entry
(`@leyyo/graphdb-neo4j/sdk`, `-arango/sdk`, `-dgraph/sdk`, `-gremlin/sdk`).
`.configure({ eager: true })`, `GRAPHDB_{DRIVER}_EAGER` or the area's `GRAPHDB_EAGER` (which wins)
open it at bootstrap again where that matters more; the memory graph is eager by default.

```ts
GraphdbNeo4j.create().configure(GRAPHDB_NEO4J_CONFIG).attach(); // checked at start, opened by its first call
GraphdbArango.create('reports').configure(GRAPHDB_ARANGO_CONFIG).attach(); // GRAPHDB_ARANGO_REPORTS_EAGER=true to open it at start
// GRAPHDB_EAGER=true: every graph connection opens at start, without a code change
```

**What it brings.**

- A pod that never uses a connection never connects nor loads its library; the start is shorter.
- The health check is `UP` (idle) without a ping until the connection opens, so a connection
  nobody used yet never takes a pod out of traffic.
- Concurrent first calls share one open.
- A first open that fails costs one call: a required connection fails it and tries again on its
  next; an optional one is marked down, fails its calls at once and is opened again in the
  background.
- The cost moves to the first call: it pays the connect and the load, and a wrong password or an
  unreachable server shows there, not at start. `GRAPHDB_EAGER=true` brings the start-time check
  back without a code change.
- Migrations and seeds at start open only the connections they have steps for.
- A connection attached in a later hook of the start is migrated before it is seeded, before the
  application counts as running; one attached while it runs is warned of (2026-12-24).
- A connection attached later than the start of `GraphHost` (inside a bootstrap or a ready hook of
  the application, or while it runs) joins the same way, nothing to declare: its config is checked,
  its first call opens it, an eager one opens at once, and it closes at shutdown (2026-12-23).
- `connectionScope` (`process`, `request`) is in the options already, so a driver that opens a
  client per request on an edge runtime comes later without changing the API; the open on the
  first call stays as it is.

**graphdb-u168** graphdb-t164, graphdb-t165, graphdb-t166, graphdb-t167, graphdb-t232, graphdb-t233, graphdb-t234, graphdb-t236, graphdb-t237

**graphdb-d171** graphdb-t169 — `connectionScope: 'request'` on a driver that runs `process` only:
refused at attach, or at start when the options come from a config, never ignored.

**graphdb-e172** graphdb-t170 — A driver that lists `request` in its `connectionScopes` runs per
request, and a connection of that scope still opens on its first call.

**graphdb-d173** graphdb-t170 — `eager` with `connectionScope: 'request'`: refused
(`leyyo.graphdb.eager-request`), the option at attach, or `GRAPHDB_EAGER=true` at start; never
ignored.

## At parity with NestJS

- **The library's own client.** `native` gives the driver of the library (neo4j-driver's
  `Driver`, arangojs's `Database`, ...), as a hand-written Nest provider would.
- **Several named connections.** Possible in Nest with one injection token per connection; Leyyo
  names them in `create(name)` and reads their config keys from the name.

**graphdb-u21**
