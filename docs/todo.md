# Later phases

- **Neptune on a real cluster** (postponed by the user, 2026-11-07): `@leyyo/graphdb-neptune` is
  tested only against a fake server; run `graphSuite` with `GRAPHDB_NEPTUNE_URL` (and
  `GRAPHDB_NEPTUNE_REGION` for IAM) once a cluster is at hand.
- **Transactions**: `database.transaction(async (tx) => ...)` with `tx.execute`, committed or
  rolled back as a whole. Until then through `native` (Neo4j sessions, ArangoDB stream
  transactions, Dgraph `newTxn()`, ArcadeDB `/begin`, Gremlin sessions).
- **Neptune Gremlin with IAM**: `@leyyo/graphdb-gremlin` connects to Neptune without IAM today; a
  signer of the WebSocket handshake (SigV4 headers, refreshed on reconnect) would add it, in
  `@leyyo/graphdb-neptune` on top of the Gremlin driver.
- **Neptune over Bolt**: openCypher over Bolt with a SigV4 auth token, if HTTPS is ever too slow;
  it would make the Neptune driver depend on `@leyyo/graphdb-neo4j`.
- **Dgraph writes in `execute`**: an upsert block run and committed by `execute`; today mutations
  go through `native` (`design.md` section 11).
- **Streams**: large answers as a stream (Neo4j `session.run` as a stream, ArangoDB batches,
  Gremlin `client.stream`).
- **More databases**: JanusGraph and Cosmos DB need nothing of their own (Gremlin); TigerGraph,
  NebulaGraph or FalkorDB as drivers of their own when a project needs them.
