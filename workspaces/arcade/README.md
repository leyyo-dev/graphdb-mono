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

                                           ░██
                                           ░██
 ░██████  ░██░████░███████  ░██████  ░████████ ░███████
      ░██ ░███   ░██    ░██      ░██░██    ░██░██    ░██
 ░███████ ░██    ░██        ░███████░██    ░██░█████████
░██   ░██ ░██    ░██    ░██░██   ░██░██   ░███░██
 ░█████░██░██     ░███████  ░█████░██░█████░██ ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 graph
🟩 graphdb
🟩 database
🟩 arcadedb
🟩 cypher

🟦 typescript

🟥 x-be-component
🟥 x-mr-child

# @leyyo/graphdb-arcade

The ArcadeDB driver of `@leyyo/graphdb`, on ArcadeDB's HTTP API through Node's `fetch`; there is
no Node.js library of ArcadeDB to install.

```ts
import { ArcadeDatabase } from '@leyyo/graphdb-arcade';

const kg = ArcadeDatabase.create('kg')
  .graph({ url: 'http://db:2480', database: 'kg', user, password })
  .arcade({ language: 'cypher' }) // the language of execute; `sql` by default
  .attach();

await kg.execute('CREATE (:Person {id: $id})', { id: 7 });
await kg.native.query('SELECT FROM Person WHERE id = :id', { id: 7 }, { language: 'sql' });
```

`execute` runs a command in the connection's language with named parameters (`:name` in SQL,
`$name` in Cypher); the rows are the `result` of the answer. `native` is an `ArcadeClient`:
`command(...)` and the read-only `query(...)` in any language (`ArcadeLanguageItems`). It throws
the error classes of `@leyyo/graphdb` itself; a `DuplicatedKeyException` is
`GraphConstraintError`. Each call is one HTTP request, so `pool` and `connectTimeoutMs` are not
used.
