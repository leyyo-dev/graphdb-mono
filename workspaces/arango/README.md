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
import { ArangoDatabase } from '@leyyo/graphdb-arango';

const social = ArangoDatabase.create('social')
  .graph({ url: 'http://db:8529', database: 'social', user, password, pool: { max: 20 } })
  .arango({ loadBalancingStrategy: 'ROUND_ROBIN' }) // arangojs's own config
  .attach();

await social.execute('INSERT { name: @name } INTO @@users', { '@users': 'users', name: 'Ada' });
```

Queries are AQL with `@name` parameters (`@@name` for a collection); the rows are the items of the
cursor. `native` is arangojs's `Database`: collections, graphs and transactions go through it, and
`social.mapError(e)` turns its errors into the error classes of `@leyyo/graphdb`. arangojs makes a
request per call, so `connectTimeoutMs` is not used.
