import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  GraphConflictError,
  GraphConstraintError,
  GraphDatabaseError,
  GraphQueryError,
  GraphTimeoutError,
  GraphUnavailableError,
  graphs,
} from '@leyyo/graphdb';
import { graphSuite, type GraphSuiteRow } from '@leyyo/graphdb-testing';
import { GraphdbNeo4j } from '@leyyo/graphdb-neo4j';
import { GRAPHDB_MEMGRAPH_CONFIG, GraphdbMemgraph } from '@leyyo/graphdb-memgraph';
import { config, ConfigLoadError, envSource } from '@leyyo/core';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a real server when GRAPHDB_MEMGRAPH_URL is set (bolt://host:7687, with GRAPHDB_MEMGRAPH_USER,
// _PASSWORD and _DATABASE as the server needs); skipped otherwise.
const env = testTool.envOf('GRAPHDB_MEMGRAPH');
const url = env['url'];
const server = { ...env, url: url ?? '' };

describe.skipIf(url === undefined)('Memgraph server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/graphdb-memgraph',
    target: 'Memgraph (memgraph/memgraph:latest)',
    kind: 'container',
  });
  graphSuite(2, {
    // Batches of 3 rows, so the streams of the suite read several batches from the server.
    attach: (name) =>
      GraphdbMemgraph.create(name)
        .configure({ ...server, streamBatchRows: 3 })
        .attach(),
    dialect: {
      prepare: async (db, scope) => {
        await db.execute(`CREATE CONSTRAINT ON (n:${scope}) ASSERT n.id IS UNIQUE`);
      },
      cleanup: async (db, scope) => {
        await db.execute(`MATCH (n:${scope}) DETACH DELETE n`);
        await db.execute(`DROP CONSTRAINT ON (n:${scope}) ASSERT n.id IS UNIQUE`);
      },
      insert: async (db, scope, row) => {
        await db.execute(`CREATE (:${scope} {id: $id, name: $name})`, { ...row });
      },
      selectAll: async (db, scope) =>
        (
          await db.execute<GraphSuiteRow>(
            `MATCH (n:${scope}) RETURN n.id AS id, n.name AS name ORDER BY n.id`,
          )
        ).rows,
      streamAll: (db, scope) =>
        db.stream<GraphSuiteRow>(
          `MATCH (n:${scope}) RETURN n.id AS id, n.name AS name ORDER BY n.id`,
        ),
      rename: async (db, scope, row) => {
        await db.execute(`MATCH (n:${scope} {id: $id}) SET n.name = $name`, { ...row });
      },
      wrong: 'MATC (n) RETURN n',
      hasConstraints: true,
      transaction: () => ({}),
    },
  });

  describe('parameters', () => {
    afterEach(() => {
      graphs.$testReset();
    });

    test('[graphdb-t115] an integer parameter is an Integer: LIMIT $limit works', async () => {
      const db = GraphdbMemgraph.create('params').configure(server).attach();
      await db.connect();
      const { rows } = await db.execute<{ i: number }>(
        'UNWIND range(1, $to) AS i RETURN i LIMIT $limit',
        { to: 5, limit: 2 },
      );
      testMatch.same(rows, [{ i: 1 }, { i: 2 }]);
      await db.close();
    });

    test('[graphdb-t116] the server stops a query after queryTimeoutMs; the client hears GraphTimeoutError before its own limit', async () => {
      const db = GraphdbMemgraph.create('slow')
        .configure({ ...server, queryTimeoutMs: 1500 })
        .attach();
      await db.connect();
      const driver = db.native;
      const startedAt = Date.now();
      const error = await testTool.rejectionOf(
        // Streams 10^10 rows over two small lists: long, but light on memory.
        db.execute(
          'UNWIND range(1, 100000) AS a UNWIND range(1, 100000) AS b WITH a, b WHERE a + b < 0 RETURN count(*) AS n',
        ),
      );
      const tookMs = Date.now() - startedAt;
      assert.ok(error instanceof GraphTimeoutError, String(error));
      // The client waits 4.5 s (1.5 s and a grace of 3 s); the server's own stop comes first, so
      // the driver is kept.
      assert.ok(tookMs < 4500, String(tookMs));
      assert.equal(db.native, driver);
      testMatch.same(await db.execute('RETURN 1 AS n'), { rows: [{ n: 1 }] });
      await db.close();
    }, 15_000);

    test('[graphdb-t117] integers are read whole: safe ones as numbers, beyond 2^53 as text; date fields stay numbers', async () => {
      const db = GraphdbMemgraph.create('integers').configure(server).attach();
      await db.connect();
      const { rows } = await db.execute(
        "RETURN 42 AS small, 9007199254740993 AS big, -9007199254740993 AS negative, [1, 9007199254740993] AS list, {n: 2, big: 9007199254740993} AS map, date('2026-11-16') AS day",
      );
      const row = rows[0] ?? {};
      assert.equal(row['small'], 42);
      assert.equal(row['big'], '9007199254740993');
      assert.equal(row['negative'], '-9007199254740993');
      testMatch.same(row['list'], [1, '9007199254740993']);
      testMatch.same(row['map'], { n: 2, big: '9007199254740993' });
      const day = row['day'] as { year: unknown; month: unknown; day: unknown };
      assert.equal(day.year, 2026);
      assert.equal(day.month, 11);
      assert.equal(day.day, 16);
      await db.close();
    });
  });
});

describe('error mapping', () => {
  afterEach(() => {
    graphs.$testReset();
  });

  /** An error as Memgraph gives it through neo4j-driver. */
  const memgraphError = (
    message: string,
    code = 'Memgraph.ClientError.MemgraphError.MemgraphError',
  ): Error => Object.assign(new Error(message), { code });

  test('[graphdb-t118] maps the messages of Memgraph and the codes of the driver', () => {
    const db = GraphdbMemgraph.create().configure({ url: 'bolt://localhost' }).attach();
    const cases: [Error, abstract new (...args: never[]) => object][] = [
      [
        memgraphError('Unable to commit due to unique constraint violation on :L(id)'),
        GraphConstraintError,
      ],
      [
        memgraphError(
          'Cannot resolve conflicting transactions.',
          'Memgraph.TransientError.MemgraphError.MemgraphError',
        ),
        GraphConflictError,
      ],
      [memgraphError("line 1:1 mismatched input 'MATC'"), GraphQueryError],
      [
        memgraphError('Something broke', 'Memgraph.DatabaseError.MemgraphError.MemgraphError'),
        GraphDatabaseError,
      ],
      [Object.assign(new Error('gone'), { code: 'ServiceUnavailable' }), GraphUnavailableError],
    ];
    for (const [error, cls] of cases) {
      assert.ok(db.mapError(error) instanceof cls, error.message);
    }
  });

  test('[graphdb-t119] is a GraphdbNeo4j of its own tech', () => {
    const db = GraphdbMemgraph.create('mg').configure({ url: 'bolt://localhost' }).attach();
    assert.equal(db.tech, 'memgraph');
    assert.equal(graphs.get(GraphdbNeo4j, 'mg'), db);
    assert.equal(graphs.get(GraphdbMemgraph, 'mg'), db);
  });

  test('[graphdb-t120] a query that timed out is GraphTimeoutError, not unavailable', () => {
    const db = GraphdbMemgraph.create().configure({ url: 'bolt://localhost' }).attach();
    const error = db.mapError(
      memgraphError('Transaction was asked to abort because of transaction timeout.'),
    );
    assert.ok(error instanceof GraphTimeoutError);
    assert.ok(!(error instanceof GraphUnavailableError));
  });
});

describe('config', () => {
  afterEach(() => {
    graphs.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[graphdb-t121] reads GRAPHDB_MEMGRAPH_* and never falls back to GRAPHDB_NEO4J_* (dsr.5.7)', async () => {
    vi.stubEnv('GRAPHDB_NEO4J_URL', 'neo4j://not-read:7687');
    vi.stubEnv('GRAPHDB_MEMGRAPH_URL', undefined);
    const missing = GraphdbMemgraph.create('missing').configure(GRAPHDB_MEMGRAPH_CONFIG).attach();
    vi.stubEnv('GRAPHDB_MEMGRAPH_GRAPH_URL', 'bolt://memgraph:7687');
    const db = GraphdbMemgraph.create('graph').configure(GRAPHDB_MEMGRAPH_CONFIG).attach();
    config.load({ sources: [envSource()] });
    assert.equal(db.$leyyo.options().url, 'bolt://memgraph:7687');
    await assert.rejects(missing.connect(), ConfigLoadError);
  });
});
