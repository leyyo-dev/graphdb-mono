import { afterEach, describe, expect, it } from 'vitest';
import {
  GraphConflictError,
  GraphConstraintError,
  GraphDatabaseError,
  GraphQueryError,
  GraphUnavailableError,
  graphs,
  type GraphOptions,
} from '@leyyo/graphdb';
import { graphSuite, type GraphSuiteRow } from '@leyyo/graphdb/testing';
import { Neo4jDatabase } from '@leyyo/graphdb-neo4j';
import { MemgraphDatabase } from '@leyyo/graphdb-memgraph';

// Runs against a real server when MEMGRAPH_URL is set (bolt://host:port, with user:password@ when
// the server has users); skipped otherwise.
const url = process.env['MEMGRAPH_URL'];

/** The options of `.graph(...)` from a connection URL. */
function optionsOf(value: string): GraphOptions {
  const parsed = new URL(value);
  return {
    url: `${parsed.protocol}//${parsed.host}`,
    ...(parsed.username === ''
      ? {}
      : {
          user: decodeURIComponent(parsed.username),
          password: decodeURIComponent(parsed.password),
        }),
  };
}

describe.skipIf(url === undefined)('[2] Memgraph server', () => {
  graphSuite(2, {
    attach: (name) =>
      MemgraphDatabase.create(name)
        .graph(optionsOf(url ?? ''))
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
      rename: async (db, scope, row) => {
        await db.execute(`MATCH (n:${scope} {id: $id}) SET n.name = $name`, { ...row });
      },
      wrong: 'MATC (n) RETURN n',
      hasConstraints: true,
    },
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
    const db = MemgraphDatabase.create().graph({ url: 'bolt://localhost' }).attach();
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

  it('[3.1.2] is a Neo4jDatabase of its own tech', () => {
    const db = MemgraphDatabase.create('mg').graph({ url: 'bolt://localhost' }).attach();
    expect(db.tech).toBe('memgraph');
    expect(graphs.get(Neo4jDatabase, 'mg')).toBe(db);
    expect(graphs.get(MemgraphDatabase, 'mg')).toBe(db);
  });
});
