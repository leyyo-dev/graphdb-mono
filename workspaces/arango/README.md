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

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/graphdb-arango

The ArangoDB driver of `@leyyo/graphdb`, on `arangojs`. Applications import `arangojs`, `aql` and
`Database` from here and never install the library themselves.

```ts
import { GRAPHDB_ARANGO_CONFIG, GraphdbArango } from '@leyyo/graphdb-arango';

GraphdbArango.configure(GRAPHDB_ARANGO_CONFIG); // GRAPHDB_ARANGO_*
const social = GraphdbArango.create('social')
  .configure({ url: 'http://db:8529', database: 'social', user, password, pool: { max: 20 } })
  .native({ loadBalancingStrategy: 'ROUND_ROBIN' }) // arangojs's own config
  .attach();

await social.execute('INSERT { name: @name } INTO @@users', { '@users': 'users', name: 'Ada' });
```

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

## Environment variables

| Key                                   | Type                 | Default    | Secret | Aliases |
| ------------------------------------- | -------------------- | ---------- | ------ | ------- |
| `GRAPHDB_ARANGO_URL`                  | text                 | (required) |        |         |
| `GRAPHDB_ARANGO_DATABASE`             | text \| undefined    | (optional) |        |         |
| `GRAPHDB_ARANGO_USER`                 | text \| undefined    | (optional) |        |         |
| `GRAPHDB_ARANGO_PASSWORD`             | text \| undefined    | (optional) | secret |         |
| `GRAPHDB_ARANGO_POOL_MAX`             | integer \| undefined | (optional) |        |         |
| `GRAPHDB_ARANGO_POOL_IDLE_TIMEOUT_MS` | integer \| undefined | (optional) |        |         |
| `GRAPHDB_ARANGO_CONNECT_TIMEOUT_MS`   | integer \| undefined | (optional) |        |         |
| `GRAPHDB_ARANGO_QUERY_TIMEOUT_MS`     | integer \| undefined | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The package defines no developer error codes.

## Literals

The package defines no literals.

<!-- lists:end -->
