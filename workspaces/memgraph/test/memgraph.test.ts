import { afterEach, describe, expect, it, vi } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import {
  GraphConflictError,
  GraphConstraintError,
  GraphDatabaseError,
  GraphQueryError,
  GraphTimeoutError,
  GraphUnavailableError,
  graphs,
} from '@leyyo/graphdb';
import { graphSuite, type GraphSuiteRow } from '@leyyo/graphdb/testing';
import { GraphdbNeo4j } from '@leyyo/graphdb-neo4j';
import { GRAPHDB_MEMGRAPH_CONFIG, GraphdbMemgraph } from '@leyyo/graphdb-memgraph';
import { config, ConfigLoadError, envSource } from '@leyyo/core';

// Runs against a real server when GRAPHDB_MEMGRAPH_URL is set (bolt://host:7687, with GRAPHDB_MEMGRAPH_USER,
// _PASSWORD and _DATABASE as the server needs); skipped otherwise.
const env = testTool.envOf('GRAPHDB_MEMGRAPH');
const url = env['url'];
const server = { ...env, url: url ?? '' };

describe.skipIf(url === undefined)('[2] Memgraph server', () => {
  graphSuite(2, {
    attach: (name) => GraphdbMemgraph.create(name).configure(server).attach(),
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
      rename: async (db, scope, row) => {
        await db.execute(`MATCH (n:${scope} {id: $id}) SET n.name = $name`, { ...row });
      },
      wrong: 'MATC (n) RETURN n',
      hasConstraints: true,
      transaction: () => ({}),
    },
  });

  describe('[2.4] parameters', () => {
    afterEach(() => {
      graphs.$testReset();
    });

    it('[2.4.1] an integer parameter is an Integer: LIMIT $limit works', async () => {
      const db = GraphdbMemgraph.create('params').configure(server).attach();
      await db.connect();
      const { rows } = await db.execute<{ i: number }>(
        'UNWIND range(1, $to) AS i RETURN i LIMIT $limit',
        { to: 5, limit: 2 },
      );
      expect(rows).toEqual([{ i: 1 }, { i: 2 }]);
      await db.close();
    });
  });
});

describe('[3.1] error mapping', () => {
  afterEach(() => {
    graphs.$testReset();
  });

  /** An error as Memgraph gives it through neo4j-driver. */
  const memgraphError = (
    message: string,
    code = 'Memgraph.ClientError.MemgraphError.MemgraphError',
  ): Error => Object.assign(new Error(message), { code });

  it('[3.1.1] maps the messages of Memgraph and the codes of the driver', () => {
    const db = GraphdbMemgraph.create().configure({ url: 'bolt://localhost' }).attach();
    const cases: [Error, unknown][] = [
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
      expect(db.mapError(error), error.message).toBeInstanceOf(cls);
    }
  });

  it('[3.1.2] is a GraphdbNeo4j of its own tech', () => {
    const db = GraphdbMemgraph.create('mg').configure({ url: 'bolt://localhost' }).attach();
    expect(db.tech).toBe('memgraph');
    expect(graphs.get(GraphdbNeo4j, 'mg')).toBe(db);
    expect(graphs.get(GraphdbMemgraph, 'mg')).toBe(db);
  });

  it('[3.1.3] a query that timed out is GraphTimeoutError, not unavailable', () => {
    const db = GraphdbMemgraph.create().configure({ url: 'bolt://localhost' }).attach();
    const error = db.mapError(
      memgraphError('Transaction was asked to abort because of transaction timeout.'),
    );
    expect(error).toBeInstanceOf(GraphTimeoutError);
    expect(error).not.toBeInstanceOf(GraphUnavailableError);
  });
});

describe('[3.2] config', () => {
  afterEach(() => {
    graphs.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  it('[3.2.1] reads GRAPHDB_MEMGRAPH_* and never falls back to GRAPHDB_NEO4J_* (dsr.5.7)', async () => {
    vi.stubEnv('GRAPHDB_NEO4J_URL', 'neo4j://not-read:7687');
    vi.stubEnv('GRAPHDB_MEMGRAPH_URL', undefined);
    const missing = GraphdbMemgraph.create('missing').configure(GRAPHDB_MEMGRAPH_CONFIG).attach();
    vi.stubEnv('GRAPHDB_MEMGRAPH_GRAPH_URL', 'bolt://memgraph:7687');
    const db = GraphdbMemgraph.create('graph').configure(GRAPHDB_MEMGRAPH_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(db.$leyyo.options().url).toBe('bolt://memgraph:7687');
    await expect(missing.connect()).rejects.toBeInstanceOf(ConfigLoadError);
  });
});
