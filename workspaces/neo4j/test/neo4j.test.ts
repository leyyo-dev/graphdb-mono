import { afterEach, describe, expect, it } from 'vitest';
import {
  GraphAuthenticationError,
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

// Runs against a real server when NEO4J_URL is set (neo4j://user:password@host:port/database,
// the database optional); skipped otherwise.
const url = process.env['NEO4J_URL'];

/** The options of `.graph(...)` from a connection URL. */
function optionsOf(value: string): GraphOptions {
  const parsed = new URL(value);
  const database = parsed.pathname.slice(1);
  return {
    url: `${parsed.protocol}//${parsed.host}`,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    ...(database === '' ? {} : { database }),
  };
}

describe.skipIf(url === undefined)('[2] Neo4j server', () => {
  graphSuite(2, {
    attach: (name) =>
      Neo4jDatabase.create(name)
        .graph(optionsOf(url ?? ''))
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
    const db = Neo4jDatabase.create().graph({ url: 'neo4j://localhost' }).attach();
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
    const db = Neo4jDatabase.create()
      .graph({ url: 'bolt://127.0.0.1:1', user: 'x', password: 'x', connectTimeoutMs: 1000 })
      .attach();
    await expect(db.connect()).rejects.toThrow(GraphUnavailableError);
    expect(db.isConnected).toBe(false);
  });
});
