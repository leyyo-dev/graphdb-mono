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

 ░██████  ░██░████░██████  ░████████  ░████████ ░███████
      ░██ ░███         ░██ ░██    ░██░██    ░██░██    ░██
 ░███████ ░██     ░███████ ░██    ░██░██    ░██░██    ░██
░██   ░██ ░██    ░██   ░██ ░██    ░██░██   ░███░██    ░██
 ░█████░██░██     ░█████░██░██    ░██ ░█████░██ ░███████
                                            ░██
                                      ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graph
🟩 graphdb
🟩 database
🟩 arangodb
🟩 aql
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/graphdb-arango

The ArangoDB driver of `@leyyo/graphdb`, on `arangojs`. Applications import `arangojs`, `aql` and
`Database` from `@leyyo/graphdb-arango/sdk` and never install the library themselves. The main
entry does not re-export them: importing the driver loads no arangojs, and the driver loads it
when a connection opens.

**Breaking:** `aql`, `arangojs` and `Database` no longer come from `@leyyo/graphdb-arango`. A
project that imported them from there changes the import:

```ts
import { aql, type Database } from '@leyyo/graphdb-arango/sdk';
```

```ts
import { GRAPHDB_ARANGO_CONFIG, GraphdbArango } from '@leyyo/graphdb-arango';

GraphdbArango.configure(GRAPHDB_ARANGO_CONFIG); // GRAPHDB_ARANGO_*
const social = GraphdbArango.create('social')
  .configure({ url: 'https://db:8529', database: 'social', user, password, pool: { max: 20 } })
  .native({ loadBalancingStrategy: 'ROUND_ROBIN' }) // arangojs's own config
  .attach();

await social.execute('INSERT { name: @name } INTO @@users', { '@users': 'users', name: 'Ada' });
```

A connection opens on its first call (see "When a connection opens" of `@leyyo/graphdb`), and
the driver loads arangojs then; its config is still read and checked at start.
`GRAPHDB_ARANGO_EAGER=true` (or `eager: true`) opens it at bootstrap, and `GRAPHDB_EAGER` wins over
both. `.native` before the open throws `leyyo.graphdb.not-open`.

`stream(query, params?)` reads a streaming cursor (`stream: true`) batch by batch
(`streamBatchRows` items, `batchSize`); the cursor lives on the server for the idle limit of the
stream and 5 seconds (`ttl`, at least 30 seconds) and is killed when the loop breaks off. In a
transaction every cursor request goes through the transaction.

Queries are AQL with `@name` parameters (`@@name` for a collection); the rows are the items of the
cursor. `native` is arangojs's `Database`: collections, graphs and transactions go through it, and
`social.mapError(e)` turns its errors into the error classes of `@leyyo/graphdb`. arangojs makes a
request per call, so `connectTimeoutMs` is not used. ArangoDB kills a query after
`queryTimeoutMs` itself (`maxRuntime`, in whole seconds), and arangojs waits that long and a grace
for every request (unless `.native({ timeout })` gives its own), so no query is left running on
the server after the client gave up.

Integers beyond 2^53 lose digits: arangojs parses every answer with `Response.json()` and offers
no hook for the parse (its `afterResponse` sees the response before the parse, but changing how
the library reads it would reach into its internals), so the org's rule of integers beyond 2^53
as text cannot be kept here. Store such values as strings, or return them as strings from the
query (`TO_STRING(doc.big)`).

<!-- lists:start -->

**Behaviour change (2026-12-02, common-1660):** off loopback the `url` must be `https://` with the server's
certificate verified, in every environment, through the transport policy of `@leyyo/core`
(`transportPolicy`); before, `http://` sent the user and the password in plain text. `http://`
and `.native({ agentOptions: { connect: { rejectUnauthorized: false } } })` off loopback are
refused at attach (or when the config is read) with `leyyo.core.transport.refused` (graphdb-t184, graphdb-t185). On
loopback nothing changes. A server signed by a private CA:
`.native({ agentOptions: { connect: { ca } } })`. Only when something else protects the path (a service mesh doing mTLS, a closed
network), give the connection an exception with its reason, `insecure: { reason: 'mTLS by the
mesh' }` in the options or `GRAPHDB_ARANGO_INSECURE_REASON`. The reason is required in `staging` and
`production`; every exception is warned about once and listed in the health output
(`transport-exceptions`).

## User and password

A `user` needs its `password`: without one the open fails with `leyyo.graphdb.missing-password`
(graphdb-t248). The `root` of a new ArangoDB has an empty password: give `password: ''` in the options in code for it. An empty `GRAPHDB_ARANGO_PASSWORD` counts as missing.

**Behaviour change (2026-12-24):** before, an empty password was sent for a user without one.

## Environment variables

| Key                                     | Type                 | Default    | Secret | Aliases |
| --------------------------------------- | -------------------- | ---------- | ------ | ------- |
| `GRAPHDB_ARANGO_URL`                    | text                 | (required) |        |         |
| `GRAPHDB_ARANGO_DATABASE`               | text \| undefined    | (optional) |        |         |
| `GRAPHDB_ARANGO_USER`                   | text \| undefined    | (optional) |        |         |
| `GRAPHDB_ARANGO_PASSWORD`               | text \| undefined    | (optional) | secret |         |
| `GRAPHDB_ARANGO_POOL_MAX`               | integer \| undefined | (optional) |        |         |
| `GRAPHDB_ARANGO_POOL_IDLE_TIMEOUT_MS`   | integer \| undefined | (optional) |        |         |
| `GRAPHDB_ARANGO_CONNECT_TIMEOUT_MS`     | integer \| undefined | (optional) |        |         |
| `GRAPHDB_ARANGO_QUERY_TIMEOUT_MS`       | integer \| undefined | (optional) |        |         |
| `GRAPHDB_ARANGO_STREAM_BATCH_ROWS`      | integer \| undefined | (optional) |        |         |
| `GRAPHDB_ARANGO_STREAM_IDLE_TIMEOUT_MS` | integer \| undefined | (optional) |        |         |
| `GRAPHDB_ARANGO_EAGER`                  | boolean \| undefined | (optional) |        |         |
| `GRAPHDB_ARANGO_INSECURE_REASON`        | text \| undefined    | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The package defines no developer error codes.

## Literals

The package defines no literals.

<!-- lists:end -->
