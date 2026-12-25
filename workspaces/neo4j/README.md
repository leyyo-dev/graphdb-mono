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

                                 ░████  ░██
                                ░██ ██
░████████  ░███████  ░███████  ░██  ██  ░██
░██    ░██░██    ░██░██    ░██░██   ██  ░██
░██    ░██░█████████░██    ░██░█████████░██
░██    ░██░██       ░██    ░██     ░██  ░██
░██    ░██ ░███████  ░███████      ░██  ░██
                                        ░██
                                      ░███
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graph
🟩 graphdb
🟩 database
🟩 neo4j
🟩 cypher
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/graphdb-neo4j

The Neo4j driver of `@leyyo/graphdb`, on `neo4j-driver`. Applications (and
`@leyyo/graphdb-memgraph`) import `neo4j` from `@leyyo/graphdb-neo4j/sdk` and never install it
themselves. The main entry does not re-export it: importing the driver loads no neo4j-driver, and
the driver loads it when a connection opens.

**Breaking:** `neo4j` no longer comes from `@leyyo/graphdb-neo4j`. A project that imported it from
there changes the import:

```ts
import { neo4j } from '@leyyo/graphdb-neo4j/sdk'; // was: import { neo4j } from '@leyyo/graphdb-neo4j'
```

```ts
import { GRAPHDB_NEO4J_CONFIG, GraphdbNeo4j } from '@leyyo/graphdb-neo4j';

const main = GraphdbNeo4j.create().configure(GRAPHDB_NEO4J_CONFIG).attach(); // GRAPHDB_NEO4J_*
const social = GraphdbNeo4j.create('social')
  .configure({ url: 'neo4j://db:7687', user, password, database: 'social', pool: { max: 50 } })
  .native({ encrypted: 'ENCRYPTION_ON' }) // the driver's own config
  .attach();

await main.execute('MATCH (p:Person {id: $id}) SET p.name = $name', { id: 7, name: 'Ada' });
```

A connection opens on its first call (see "When a connection opens" of `@leyyo/graphdb`), and
the driver loads neo4j-driver then; its config is still read and checked at start.
`GRAPHDB_NEO4J_EAGER=true` (or `eager: true`) opens it at bootstrap, and `GRAPHDB_EAGER` wins over
both. `.native` before the open throws `leyyo.graphdb.not-open`.

`stream(query, params?)` gives the records as the server sends them: the session pulls
`streamBatchRows` records at a time (`fetchSize`, 1000 by default) and the next ones only as the
loop reads, and it is closed when the loop ends or breaks off (the rest is discarded on the
server). `queryTimeoutMs` is the transaction's limit, so it runs until the last row is read: a
long stream needs a longer one. In a transaction, read a `tx.stream` to its end (or break off)
before the next query, or the driver buffers the rest of it (graphdb-t228).

Queries are Cypher with `$name` parameters, each run as an auto-commit query in a write session,
so schema changes and `CALL { ... } IN TRANSACTIONS` work too. A row is a record as an object;
integers are read whole and come back as numbers up to 2^53 and as the string of their digits
beyond it (`9007199254740993` → `'9007199254740993'`), in lists, maps and the properties of nodes,
relationships and paths too; the fields of temporal and spatial values stay numbers.
`.native({ disableLosslessIntegers: false })` keeps neo4j's `Integer`, `disableLosslessIntegers:
true` the driver's numbers (beyond 2^53 they lose digits). A parameter that is a safe integer goes out as an `Integer`, in arrays and plain
objects too, so `LIMIT $limit` and integer properties work; other numbers go out as `Float`. `native` is the driver; transactions go through its sessions, and
`main.mapError(e)` turns their errors into the error classes of `@leyyo/graphdb`. The driver has
no idle timeout, so `pool.idleTimeoutMs` is not used.

The server stops a query or a transaction after `queryTimeoutMs` itself (its transaction
timeout; it checks every 2 seconds). The client waits that long and 3 seconds more (5 % for long
limits): a request still without an answer then fails with `GraphTimeoutError` (504; the
connection stays up), and the driver of the connection is replaced by a new one, since its socket
no longer answers. Memgraph works the same way.

<!-- lists:start -->

**Behaviour change (2026-12-02, common-1660):** a connection off loopback goes with TLS and the server's
certificate verified, in every environment, through the transport policy of `@leyyo/core`
(`transportPolicy`). A plain scheme (`neo4j://`, `bolt://`) off loopback gets `encrypted: true`
(the system's CAs) unless `.native(...)` sets `encrypted`; before, it went in plain text.
`neo4j+s://` and `bolt+s://` go as they are. `encrypted: false`, the `+ssc` schemes and
`trust: 'TRUST_ALL_CERTIFICATES'` off loopback are refused at attach (or when the config is read)
with `leyyo.core.transport.refused` (graphdb-t180..t182). On loopback nothing changes. A server signed by a
private CA: `.native({ trust: 'TRUST_CUSTOM_CA_SIGNED_CERTIFICATES', trustedCertificates:
['/etc/ssl/certs/db-ca.pem'] })`. Only when something else protects the path (a service mesh doing mTLS, a closed
network), give the connection an exception with its reason, `insecure: { reason: 'mTLS by the
mesh' }` in the options or `GRAPHDB_NEO4J_INSECURE_REASON`. The reason is required in `staging` and
`production`; every exception is warned about once and listed in the health output
(`transport-exceptions`).

## User and password

A `user` needs its `password`: without one the open fails with `leyyo.graphdb.missing-password`
(graphdb-t251). An empty password is sent only when the options in code give `password: ''`. An empty `GRAPHDB_NEO4J_PASSWORD` counts as missing.

**Behaviour change (2026-12-24):** before, an empty password was sent for a user without one.

## Environment variables

| Key                                    | Type                 | Default    | Secret | Aliases |
| -------------------------------------- | -------------------- | ---------- | ------ | ------- |
| `GRAPHDB_NEO4J_URL`                    | text                 | (required) |        |         |
| `GRAPHDB_NEO4J_DATABASE`               | text \| undefined    | (optional) |        |         |
| `GRAPHDB_NEO4J_USER`                   | text \| undefined    | (optional) |        |         |
| `GRAPHDB_NEO4J_PASSWORD`               | text \| undefined    | (optional) | secret |         |
| `GRAPHDB_NEO4J_POOL_MAX`               | integer \| undefined | (optional) |        |         |
| `GRAPHDB_NEO4J_POOL_IDLE_TIMEOUT_MS`   | integer \| undefined | (optional) |        |         |
| `GRAPHDB_NEO4J_CONNECT_TIMEOUT_MS`     | integer \| undefined | (optional) |        |         |
| `GRAPHDB_NEO4J_QUERY_TIMEOUT_MS`       | integer \| undefined | (optional) |        |         |
| `GRAPHDB_NEO4J_STREAM_BATCH_ROWS`      | integer \| undefined | (optional) |        |         |
| `GRAPHDB_NEO4J_STREAM_IDLE_TIMEOUT_MS` | integer \| undefined | (optional) |        |         |
| `GRAPHDB_NEO4J_EAGER`                  | boolean \| undefined | (optional) |        |         |
| `GRAPHDB_NEO4J_INSECURE_REASON`        | text \| undefined    | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                     | Message                                        |
| ------------------------ | ---------------------------------------------- |
| `leyyo.graphdb.not-open` | neo4j-driver is loaded when a connection opens |

## Literals

The package defines no literals.

<!-- lists:end -->
