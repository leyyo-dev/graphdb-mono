# Later phases

- [1][acc] **Neptune on a real cluster** (postponed by the user, 2026-11-07):
  `@leyyo/graphdb-neptune` is tested only against a fake server; run `graphSuite` with
  `GRAPHDB_NEPTUNE_URL` (and `GRAPHDB_NEPTUNE_REGION` for IAM) once a cluster is at hand. With it, check the records (`[2.6]`, 2026-11-20): that Neptune takes the openCypher of `getRecord` / `setRecordIf` (`OPTIONAL MATCH … WHERE e IS NULL CREATE`, `count` after `DELETE`) and that concurrent writers are serialized or fail with `ConcurrentModificationException`; the fake server answers one request at a time and cannot show a race.
- [3][acc] **Neptune Gremlin with IAM**: `@leyyo/graphdb-gremlin` connects to Neptune without IAM
  today; a signer of the WebSocket handshake (SigV4 headers, refreshed on reconnect) would add it,
  in `@leyyo/graphdb-neptune` on top of the Gremlin driver.
- [4][nth] **Neptune over Bolt**: openCypher over Bolt with a SigV4 auth token, if HTTPS is ever
  too slow; it would make the Neptune driver depend on `@leyyo/graphdb-neo4j`.
- [5][low] **Dgraph writes in `execute`**: an upsert block run and committed by `execute`; today
  mutations go through `native` (`design.md` section 11). Then `transaction` with `newTxn()`.
- [6][low] **Streams**: large answers as a stream (Neo4j `session.run` as a stream, ArangoDB
  batches, Gremlin `client.stream`).
- [7][nth] **More databases**: JanusGraph and Cosmos DB need nothing of their own (Gremlin);
  TigerGraph, NebulaGraph or FalkorDB as drivers of their own when a project needs them.
- [8][nth] **An entity layer for graphs** (the user, 2026-11-11): a model of nodes and edges with
  their properties, like `@leyyo/entity` for documents (or an ORM), that a project writes to once
  and every graph driver runs (Memgraph, Neo4j, Neptune, Gremlin, ArangoDB, Dgraph), compiling the
  queries per driver. Until then a project that queries a graph picks one query language (the
  openCypher family) and its graph drivers are fixed; with it, the others become options.
  - Its commands, named like the repository of `@leyyo/entity` (`get` throws, `find` returns
    `undefined`): nodes `insertNode`, `upsertNode`, `getNode` / `findNode`, `updateNode` (set and
    unset properties), `removeNode` (with its edges), `listNodes(label, where, { limit, offset })`;
    edges `link`, `upsertLink`, `unlink`, `hasLink`, `linksOf(node, { type, direction })`,
    `listLinks(type, where, { limit, offset })`; walks `reachable(from, { types, direction,
maxDepth, where })`, `hasPath(from, to, { types, maxDepth })`, `ancestors` / `descendants`,
    `wouldCycle(from, type, to)`; `match(pattern)` (hops with a type, a direction, a repeat range
    and an edge filter, returning chosen node and edge fields); `count`, `batch(ops)` in one
    transaction, and `run(query)` as the escape hatch.
  - Edge properties are filterable in every walk (an owner, an expiry), since products scope
    their graphs by them.

## From the notes (user, 2026-11-17)

- [9][low] dgraph parses an answer with `JSON.parse` unguarded (`dgraph/src/dgraph.ts` near 135); a
  non-JSON 2xx becomes a native `SyntaxError` (defect catalog D5).
