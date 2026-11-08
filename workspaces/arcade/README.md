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
import { GRAPHDB_ARCADE_CONFIG, GraphdbArcade } from '@leyyo/graphdb-arcade';

GraphdbArcade.create().configure(GRAPHDB_ARCADE_CONFIG).attach(); // GRAPHDB_ARCADE_*
const kg = GraphdbArcade.create('kg')
  // language: the language of execute; `sql` by default
  .configure({ url: 'http://db:2480', database: 'kg', user, password, language: 'cypher' })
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

<!-- lists:start -->

## Environment variables

| Key                               | Type                                             | Default    | Secret | Aliases |
| --------------------------------- | ------------------------------------------------ | ---------- | ------ | ------- |
| `GRAPHDB_ARCADE_URL`              | text                                             | (required) |        |         |
| `GRAPHDB_ARCADE_DATABASE`         | text                                             | (required) |        |         |
| `GRAPHDB_ARCADE_USER`             | text \| undefined                                | (optional) |        |         |
| `GRAPHDB_ARCADE_PASSWORD`         | text \| undefined                                | (optional) | secret |         |
| `GRAPHDB_ARCADE_QUERY_TIMEOUT_MS` | integer \| undefined                             | (optional) |        |         |
| `GRAPHDB_ARCADE_LANGUAGE`         | leyyo.graphdb.arcade.ArcadeLanguage \| undefined | (optional) |        |         |

Read only when an instance is configured with the config of the driver (on demand); an instance named other than `main` reads the same keys with its name after the prefix.

## Errors

The package defines no error classes.

## Developer error codes

The codes of the `DeveloperError`s the package throws: a mistake in the code or its setup, never a runtime failure.

| Code                                    | Message                         |
| --------------------------------------- | ------------------------------- |
| `leyyo.graphdb.arcade.unknown-language` | An unknown language of ArcadeDB |

## Literals

| Type             | List                  | Values                                                                    |
| ---------------- | --------------------- | ------------------------------------------------------------------------- |
| `ArcadeLanguage` | `ArcadeLanguageItems` | `sql`, `sqlscript`, `cypher`, `opencypher`, `gremlin`, `graphql`, `mongo` |

<!-- lists:end -->
