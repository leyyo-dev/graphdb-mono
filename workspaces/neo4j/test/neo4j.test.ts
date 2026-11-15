import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphDatabaseError,
  GraphQueryError,
  GraphQuotaError,
  GraphTimeoutError,
  GraphUnavailableError,
  graphs,
} from '@leyyo/graphdb';
import { graphSuite, type GraphSuiteRow } from '@leyyo/graphdb/testing';
import { GRAPHDB_NEO4J_CONFIG, GraphdbNeo4j, neo4j } from '@leyyo/graphdb-neo4j';
import { config, envSource } from '@leyyo/core';

// Runs against a real server when GRAPHDB_NEO4J_URL is set (neo4j://host:7687, with GRAPHDB_NEO4J_USER,
// _PASSWORD and _DATABASE as the server needs); skipped otherwise.
const env = testTool.envOf('GRAPHDB_NEO4J');
const url = env['url'];
const server = { ...env, url: url ?? '' };

describe.skipIf(url === undefined)('[2] Neo4j server', () => {
  graphSuite(2, {
    attach: (name) => GraphdbNeo4j.create(name).configure(server).attach(),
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

  describe('[2.4] parameters', () => {
    afterEach(() => {
      graphs.$testReset();
    });

    test('[2.4.1] an integer parameter is an Integer: LIMIT $limit works, a fraction stays a Float', async () => {
      const db = GraphdbNeo4j.create('params').configure(server).attach();
      await db.connect();
      const { rows } = await db.execute<{ i: number }>(
        'UNWIND range(1, $to) AS i RETURN i LIMIT $limit',
        { to: 5, limit: 2 },
      );
      testMatch.same(rows, [{ i: 1 }, { i: 2 }]);
      const half = await db.execute<{ x: number }>('RETURN $x AS x', { x: 0.5 });
      testMatch.same(half.rows, [{ x: 0.5 }]);
      await db.transaction(async (tx) => {
        testMatch.same(
          (await tx.execute('UNWIND [1, 2, 3] AS i RETURN i LIMIT $n', { n: 1 })).rows,
          [{ i: 1 }],
        );
      });
      await db.close();
    });
  });
});

describe('[3.1] error mapping', () => {
  afterEach(() => {
    graphs.$testReset();
  });

  /** An error as neo4j-driver gives it. */
  const neo4jError = (code: string, message = 'failed'): Error =>
    Object.assign(new Error(message), { code });

  test('[3.1.1] maps the codes of the server and of the driver', () => {
    const db = GraphdbNeo4j.create().configure({ url: 'neo4j://localhost' }).attach();
    const cases: [string, abstract new (...args: never[]) => object][] = [
      ['Neo.ClientError.Schema.ConstraintValidationFailed', GraphConstraintError],
      ['Neo.TransientError.Transaction.DeadlockDetected', GraphConflictError],
      ['Neo.TransientError.General.DatabaseUnavailable', GraphUnavailableError],
      ['Neo.ClientError.Transaction.TransactionTimedOutClientConfiguration', GraphTimeoutError],
      ['Neo.ClientError.Security.Unauthorized', GraphAuthenticationError],
      ['Neo.ClientError.Statement.SyntaxError', GraphQueryError],
      ['Neo.ClientError.Procedure.ProcedureNotFound', GraphQueryError],
      ['ServiceUnavailable', GraphUnavailableError],
      ['SessionExpired', GraphUnavailableError],
      ['Neo.DatabaseError.General.UnknownError', GraphDatabaseError],
    ];
    for (const [code, cls] of cases) {
      assert.ok(db.mapError(neo4jError(code)) instanceof cls, code);
    }
    assert.ok(db.mapError(new Error('no code')) instanceof GraphDatabaseError);
  });

  test('[3.1.2] a server that cannot be reached stops connect', async () => {
    const db = GraphdbNeo4j.create()
      .configure({ url: 'bolt://127.0.0.1:1', user: 'x', password: 'x', connectTimeoutMs: 1000 })
      .attach();
    await assert.rejects(db.connect(), GraphUnavailableError);
    assert.equal(db.isConnected, false);
  });

  test('[3.1.3] a timed-out query, a refused grant and a transient error of one query are not unavailable', () => {
    const db = GraphdbNeo4j.create().configure({ url: 'neo4j://localhost' }).attach();
    const cases: [string, abstract new (...args: never[]) => object][] = [
      ['Neo.ClientError.Transaction.TransactionTimedOut', GraphTimeoutError],
      ['Neo.ClientError.Security.Forbidden', GraphAuthenticationError],
      ['Neo.ClientError.Security.AuthorizationExpired', GraphAuthenticationError],
      ['Neo.TransientError.General.MemoryPoolOutOfMemoryError', GraphQuotaError],
      ['Neo.TransientError.Request.ResourceExhaustion', GraphQuotaError],
      ['Neo.TransientError.General.OutOfMemoryError', GraphQuotaError],
      ['Neo.TransientError.General.StackOverFlowError', GraphTimeoutError],
    ];
    for (const [code, cls] of cases) {
      const error = db.mapError(neo4jError(code));
      assert.ok(error instanceof cls, code);
      assert.ok(!(error instanceof GraphUnavailableError), code);
    }
  });
});

describe('[3.2] config', () => {
  afterEach(() => {
    graphs.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[3.2.1] the main connection reads GRAPHDB_NEO4J_*, another name its own keys', () => {
    vi.stubEnv('GRAPHDB_NEO4J_URL', 'neo4j://db:7687');
    vi.stubEnv('GRAPHDB_NEO4J_POOL_MAX', '20');
    vi.stubEnv('GRAPHDB_NEO4J_SOCIAL_URL', 'neo4j://social:7687');
    vi.stubEnv('GRAPHDB_NEO4J_SOCIAL_DATABASE', 'social');
    const main = GraphdbNeo4j.create().configure(GRAPHDB_NEO4J_CONFIG).attach();
    const social = GraphdbNeo4j.create('social').configure(GRAPHDB_NEO4J_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(main.$leyyo.options(), { url: 'neo4j://db:7687', pool: { max: 20 } });
    testMatch.like(social.$leyyo.options(), {
      url: 'neo4j://social:7687',
      database: 'social',
    });
  });
});

describe('[3.3] parameters', () => {
  afterEach(() => {
    graphs.$testReset();
    vi.restoreAllMocks();
  });

  test('[3.3.1] safe integers are sent as Integers, in arrays and objects too; other values stay', async () => {
    const sent: unknown[] = [];
    const session = {
      run: (_query: string, params: unknown) => {
        sent.push(params);
        return Promise.resolve({ records: [] });
      },
      close: () => Promise.resolve(),
    };
    const driver = {
      verifyConnectivity: () => Promise.resolve({}),
      session: () => session,
      close: () => Promise.resolve(),
    };
    vi.spyOn(neo4j, 'driver').mockReturnValue(driver as unknown as ReturnType<typeof neo4j.driver>);
    const db = GraphdbNeo4j.create().configure({ url: 'neo4j://localhost' }).attach();
    await db.connect();
    const at = new Date(0);
    await db.execute('RETURN 1', {
      limit: 10,
      ratio: 0.5,
      big: 2 ** 60,
      ids: [1, 2.5],
      nested: { n: 3 },
      at,
      name: 'x',
    });
    const params = sent[0] as Record<string, unknown>;
    assert.equal(neo4j.isInt(params['limit']), true);
    assert.equal(neo4j.integer.toNumber(params['limit'] as number), 10);
    assert.equal(params['ratio'], 0.5);
    assert.equal(params['big'], 2 ** 60);
    assert.equal(neo4j.isInt((params['ids'] as unknown[])[0]), true);
    assert.equal((params['ids'] as unknown[])[1], 2.5);
    assert.equal(neo4j.isInt((params['nested'] as Record<string, unknown>)['n']), true);
    assert.equal(params['at'], at);
    assert.equal(params['name'], 'x');
    await db.close();
  });
});
