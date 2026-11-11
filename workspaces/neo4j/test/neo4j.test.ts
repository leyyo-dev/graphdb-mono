import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphDatabaseError,
  GraphQueryError,
  GraphUnavailableError,
  graphs,
} from '@leyyo/graphdb';
import { graphSuite, type GraphSuiteRow, graphServerOf } from '@leyyo/graphdb/testing';
import { GRAPHDB_NEO4J_CONFIG, GraphdbNeo4j } from '@leyyo/graphdb-neo4j';
import { config, envSource } from '@leyyo/core';

// Runs against a real server when GRAPHDB_NEO4J_URL is set (neo4j://host:7687, with GRAPHDB_NEO4J_USER,
// _PASSWORD and _DATABASE as the server needs); skipped otherwise.
const server = graphServerOf('GRAPHDB_NEO4J');
const url = server?.url;

describe.skipIf(url === undefined)('[2] Neo4j server', () => {
  graphSuite(2, {
    attach: (name) =>
      GraphdbNeo4j.create(name)
        .configure(server ?? { url: '' })
        .attach(),
    dialect: {
      prepare: async (db, scope) => {
        await db.execute(
          `CREATE CONSTRAINT ${scope}_id IF NOT EXISTS FOR (n:${scope}) REQUIRE n.id IS UNIQUE`,
        );
      },
      cleanup: async (db, scope) => {
        await db.execute(`MATCH (n:${scope}) DETACH DELETE n`);
        await db.execute(`DROP CONSTRAINT ${scope}_id IF EXISTS`);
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
});

describe('[3.1] error mapping', () => {
  afterEach(() => {
    graphs.$testReset();
  });

  /** An error as neo4j-driver gives it. */
  const neo4jError = (code: string, message = 'failed'): Error =>
    Object.assign(new Error(message), { code });

  it('[3.1.1] maps the codes of the server and of the driver', () => {
    const db = GraphdbNeo4j.create().configure({ url: 'neo4j://localhost' }).attach();
    const cases: [string, unknown][] = [
      ['Neo.ClientError.Schema.ConstraintValidationFailed', GraphConstraintError],
      ['Neo.TransientError.Transaction.DeadlockDetected', GraphConflictError],
      ['Neo.TransientError.General.DatabaseUnavailable', GraphUnavailableError],
      ['Neo.ClientError.Transaction.TransactionTimedOutClientConfiguration', GraphUnavailableError],
      ['Neo.ClientError.Security.Unauthorized', GraphAuthenticationError],
      ['Neo.ClientError.Statement.SyntaxError', GraphQueryError],
      ['Neo.ClientError.Procedure.ProcedureNotFound', GraphQueryError],
      ['ServiceUnavailable', GraphUnavailableError],
      ['SessionExpired', GraphUnavailableError],
      ['Neo.DatabaseError.General.UnknownError', GraphDatabaseError],
    ];
    for (const [code, cls] of cases) {
      expect(db.mapError(neo4jError(code)), code).toBeInstanceOf(cls);
    }
    expect(db.mapError(new Error('no code'))).toBeInstanceOf(GraphDatabaseError);
  });

  it('[3.1.2] a server that cannot be reached stops connect', async () => {
    const db = GraphdbNeo4j.create()
      .configure({ url: 'bolt://127.0.0.1:1', user: 'x', password: 'x', connectTimeoutMs: 1000 })
      .attach();
    await expect(db.connect()).rejects.toThrow(GraphUnavailableError);
    expect(db.isConnected).toBe(false);
  });
});

describe('[3.2] config', () => {
  afterEach(() => {
    graphs.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  it('[3.2.1] the main connection reads GRAPHDB_NEO4J_*, another name its own keys', () => {
    vi.stubEnv('GRAPHDB_NEO4J_URL', 'neo4j://db:7687');
    vi.stubEnv('GRAPHDB_NEO4J_POOL_MAX', '20');
    vi.stubEnv('GRAPHDB_NEO4J_SOCIAL_URL', 'neo4j://social:7687');
    vi.stubEnv('GRAPHDB_NEO4J_SOCIAL_DATABASE', 'social');
    const main = GraphdbNeo4j.create().configure(GRAPHDB_NEO4J_CONFIG).attach();
    const social = GraphdbNeo4j.create('social').configure(GRAPHDB_NEO4J_CONFIG).attach();
    config.load({ sources: [envSource()] });
    expect(main.$leyyo.options()).toMatchObject({ url: 'neo4j://db:7687', pool: { max: 20 } });
    expect(social.$leyyo.options()).toMatchObject({
      url: 'neo4j://social:7687',
      database: 'social',
    });
  });
});
