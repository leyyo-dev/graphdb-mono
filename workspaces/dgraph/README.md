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

       ░██                                     ░██
       ░██                                     ░██
 ░████████ ░████████░██░████░██████  ░████████ ░████████
░██    ░██░██    ░██░███         ░██ ░██    ░██░██    ░██
░██    ░██░██    ░██░██     ░███████ ░██    ░██░██    ░██
░██   ░███░██   ░███░██    ░██   ░██ ░███   ░██░██    ░██
 ░█████░██ ░█████░██░██     ░█████░██░██░█████ ░██    ░██
                 ░██                 ░██
           ░███████                  ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graph
🟩 graphdb
🟩 database
🟩 dgraph
🟩 dql
🟩 experimental

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

Stability: experimental, no stability promise yet.

# @leyyo/graphdb-dgraph

The Dgraph driver of `@leyyo/graphdb`, on `dgraph-js` (gRPC). Applications import `dgraph` from
`@leyyo/graphdb-dgraph/sdk` and never install it themselves. The main entry does not re-export it:
importing the driver loads no dgraph-js, and the driver loads it when a connection opens.

**Breaking:** `dgraph` no longer comes from `@leyyo/graphdb-dgraph`. A project that imported it
from there changes the import:

```ts
import { dgraph } from '@leyyo/graphdb-dgraph/sdk'; // was: import { dgraph } from '@leyyo/graphdb-dgraph'
```

```ts
import { GRAPHDB_DGRAPH_CONFIG, GraphdbDgraph } from '@leyyo/graphdb-dgraph';
import { dgraph } from '@leyyo/graphdb-dgraph/sdk'; // for schema changes on native

GraphdbDgraph.configure(GRAPHDB_DGRAPH_CONFIG); // GRAPHDB_DGRAPH_*
const kg = GraphdbDgraph.create('kg')
  // user and password log in with ACLs, as they are; sslmode, apiKey and bearerToken go to the
  // connection string
  .configure({ url: 'dgraph://db:9080', user, password, sslmode: 'verify-ca' })
  .attach();

const { rows } = await kg.execute('query q($name: string) { q(func: eq(name, $name)) { uid } }', {
  name: 'Ada',
});
// rows[0] is the answer: { q: [{ uid: '0x1' }] }
```

A connection opens on its first call (see "When a connection opens" of `@leyyo/graphdb`), and
the driver loads dgraph-js then; its config is still read and checked at start.
`GRAPHDB_DGRAPH_EAGER=true` (or `eager: true`) opens it at bootstrap, and `GRAPHDB_EAGER` wins over
both. `.native` before the open throws `leyyo.graphdb.not-open`.

`stream(query, params?)` gives the one row of the answer: Dgraph answers whole.

`execute` runs a DQL query; its parameters are declared in the query and sent as strings (the
`$` is added when missing), and its one row is the JSON of the answer. An upsert block or a
mutation block of RDF N-Quads (one statement a line), as Dgraph's `/mutate` takes them, runs as a
write, committed at once; its row is the JSON of the upsert's query and, under `uids`, the uids of
the blank nodes it created (graphdb-t208, graphdb-t209):

```ts
const { rows } = await kg.execute(
  `upsert {
    query q($email: string) { u as var(func: eq(email, $email)) }
    mutation @if(eq(len(u), 0)) { set { _:rider <email> "ada@velo.test" . } }
  }`,
  { email: 'ada@velo.test' },
);
rows[0].uids.rider; // '0x2a' when it was created; {} when the e-mail was there
```

`transaction(work)` runs its queries and writes in a transaction of Dgraph (`newTxn()`): its
writes are committed together when `work` ends and discarded when it throws; Dgraph aborts one
that conflicts at its commit (`GraphConflictError`, graphdb-t210). Schema changes go through
`native`, dgraph-js's `DgraphClient` (`kg.native.alter(...)`); `kg.mapError(e)` turns their
errors into the error classes of `@leyyo/graphdb`, a `@unique` violation into
`GraphConstraintError`. The connections are gRPC's own, so `pool` and `connectTimeoutMs` are not
used. Every call of `execute` and of the open (the login, the version check) carries `queryTimeoutMs`
as its gRPC deadline, which Dgraph keeps too. An integer of the answer beyond 2^53 comes back as
the string of its digits, never rounded (graphdb-t96).

<!-- lists:start -->

**Behaviour change (2026-12-02, common-1660):** a connection off loopback goes with `sslmode=verify-ca` (TLS
with the certificate and the name of the server checked) when `sslmode` is missing, in every
environment, through the transport policy of `@leyyo/core` (`transportPolicy`). Before, the
default was `disable`, with the credentials (`password`, `apiKey`, `bearerToken`) in plain text.
`sslmode: 'disable'` and `sslmode: 'require'` (TLS that takes any certificate) off loopback are
refused at attach (or when the config is read) with `leyyo.core.transport.refused` (graphdb-t177..t179). On
loopback nothing changes. A server signed by a private CA: give gRPC its roots
(`GRPC_DEFAULT_SSL_ROOTS_FILE_PATH=/etc/ssl/certs/db-ca.pem`). Only when something else protects the path (a service mesh doing mTLS, a closed
network), give the connection an exception with its reason, `insecure: { reason: 'mTLS by the
mesh' }` in the options or `GRAPHDB_DGRAPH_INSECURE_REASON`. The reason is required in `staging` and
`production`; every exception is warned about once and listed in the health output
(`transport-exceptions`).

## Environment variables

| Key                                     | Type                                               | Default    | Secret | Aliases |
| --------------------------------------- | -------------------------------------------------- | ---------- | ------ | ------- |
| `GRAPHDB_DGRAPH_URL`                    | text                                               | (required) |        |         |
| `GRAPHDB_DGRAPH_DATABASE`               | text \| undefined                                  | (optional) |        |         |
| `GRAPHDB_DGRAPH_USER`                   | text \| undefined                                  | (optional) |        |         |
| `GRAPHDB_DGRAPH_PASSWORD`               | text \| undefined                                  | (optional) | secret |         |
| `GRAPHDB_DGRAPH_POOL_MAX`               | integer \| undefined                               | (optional) |        |         |
| `GRAPHDB_DGRAPH_POOL_IDLE_TIMEOUT_MS`   | integer \| undefined                               | (optional) |        |         |
| `GRAPHDB_DGRAPH_CONNECT_TIMEOUT_MS`     | integer \| undefined                               | (optional) |        |         |
| `GRAPHDB_DGRAPH_QUERY_TIMEOUT_MS`       | integer \| undefined                               | (optional) |        |         |
| `GRAPHDB_DGRAPH_STREAM_BATCH_ROWS`      | integer \| undefined                               | (optional) |        |         |
| `GRAPHDB_DGRAPH_STREAM_IDLE_TIMEOUT_MS` | integer \| undefined                               | (optional) |        |         |
| `GRAPHDB_DGRAPH_EAGER`                  | boolean \| undefined                               | (optional) |        |         |
| `GRAPHDB_DGRAPH_INSECURE_REASON`        | text \| undefined                                  | (optional) |        |         |
| `GRAPHDB_DGRAPH_SSLMODE`                | `disable` \| `require` \| `verify-ca` \| undefined | (optional) |        |         |
| `GRAPHDB_DGRAPH_API_KEY`                | text \| undefined                                  | (optional) | secret |         |
| `GRAPHDB_DGRAPH_BEARER_TOKEN`           | text \| undefined                                  | (optional) | secret |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                                        | Message                                                          |
| ------------------------------------------- | ---------------------------------------------------------------- |
| `leyyo.graphdb.dgraph.missing-url-password` | The Dgraph connection URL includes a username without a password |
| `leyyo.graphdb.not-open`                    | dgraph-js is loaded when a connection opens                      |

## Literals

| Type            | List                 | Values                            |
| --------------- | -------------------- | --------------------------------- |
| `DgraphSslMode` | `DgraphSslModeItems` | `disable`, `require`, `verify-ca` |

<!-- lists:end -->
