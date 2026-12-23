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
import { graphSuite, type GraphSuiteRow } from '@leyyo/graphdb-testing';
import { GRAPHDB_NEO4J_CONFIG, GraphdbNeo4j } from '@leyyo/graphdb-neo4j';
import { neo4j } from '@leyyo/graphdb-neo4j/sdk';
import { config, envSource } from '@leyyo/core';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a real server when GRAPHDB_NEO4J_URL is set (neo4j://host:7687, with GRAPHDB_NEO4J_USER,
// _PASSWORD and _DATABASE as the server needs); skipped otherwise.
const env = testTool.envOf('GRAPHDB_NEO4J');
const url = env['url'];
const server = { ...env, url: url ?? '' };

describe.skipIf(url === undefined)('Neo4j server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/graphdb-neo4j',
    target: 'Neo4j 5 (neo4j:5)',
    kind: 'container',
  });
  graphSuite(2, {
    // Batches of 3 rows, so the streams of the suite read several batches from the server.
    attach: (name) =>
      GraphdbNeo4j.create(name)
        .configure({ ...server, streamBatchRows: 3 })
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

    test('[graphdb-t127] an integer parameter is an Integer: LIMIT $limit works, a fraction stays a Float', async () => {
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

    test('[graphdb-t128] the server stops a query after queryTimeoutMs; the client hears GraphTimeoutError before its own limit', async () => {
      const db = GraphdbNeo4j.create('slow')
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

    test('[graphdb-t129] integers are read whole: safe ones as numbers, beyond 2^53 as text; date fields stay numbers', async () => {
      const db = GraphdbNeo4j.create('integers').configure(server).attach();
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
      assert.equal(neo4j.isDate(day), true);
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

  /** An error as neo4j-driver gives it. */
  const neo4jError = (code: string, message = 'failed'): Error =>
    Object.assign(new Error(message), { code });

  test('[graphdb-t130] maps the codes of the server and of the driver', () => {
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

  test('[graphdb-t131] a server that cannot be reached stops connect', async () => {
    const db = GraphdbNeo4j.create()
      .configure({ url: 'bolt://127.0.0.1:1', user: 'x', password: 'x', connectTimeoutMs: 1000 })
      .attach();
    await assert.rejects(db.connect(), GraphUnavailableError);
    assert.equal(db.isConnected, false);
  });

  test('[graphdb-t132] a timed-out query, a refused grant and a transient error of one query are not unavailable', () => {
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

describe('config', () => {
  afterEach(() => {
    graphs.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[graphdb-t133] the main connection reads GRAPHDB_NEO4J_*, another name its own keys', () => {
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

describe('parameters', () => {
  afterEach(() => {
    graphs.$testReset();
    vi.restoreAllMocks();
  });

  test('[graphdb-t134] safe integers are sent as Integers, in arrays and objects too; other values stay', async () => {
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

describe('client limit', () => {
  afterEach(() => {
    graphs.$testReset();
    vi.restoreAllMocks();
  });

  /** A fake driver whose requests answer, or never when `isLost`. */
  function fakeDriver(isLost: boolean): {
    driver: ReturnType<typeof neo4j.driver>;
    runs: unknown[];
    closes: number[];
  } {
    const runs: unknown[] = [];
    const closes: number[] = [];
    const never = (): Promise<never> => new Promise<never>(() => undefined);
    const answer = <T>(value: T): Promise<T> => (isLost ? never() : Promise.resolve(value));
    const tx = {
      run: () => answer({ records: [] }),
      commit: () => answer(undefined),
      rollback: () => answer(undefined),
      isOpen: () => true,
    };
    const session = {
      run: (_query: string, _params: unknown, options: unknown) => {
        runs.push(options);
        return answer({ records: [] });
      },
      beginTransaction: () => Promise.resolve(tx),
      // A session closes once its request has answered.
      close: () => answer(undefined),
    };
    const driver = {
      verifyConnectivity: () => Promise.resolve({}),
      session: () => session,
      close: () => {
        closes.push(1);
        return Promise.resolve();
      },
    };
    return { driver: driver as unknown as ReturnType<typeof neo4j.driver>, runs, closes };
  }

  test('[graphdb-t135] a query without an answer fails after its limit and a grace; the driver is replaced', async () => {
    const lost = fakeDriver(true);
    const fresh = fakeDriver(false);
    vi.spyOn(neo4j, 'driver').mockReturnValueOnce(lost.driver).mockReturnValueOnce(fresh.driver);
    const db = GraphdbNeo4j.create()
      .configure({ url: 'neo4j://localhost', queryTimeoutMs: 100 })
      .attach();
    await db.connect();
    const startedAt = Date.now();
    const error = await testTool.rejectionOf(db.execute('RETURN 1'));
    const tookMs = Date.now() - startedAt;
    assert.ok(error instanceof GraphTimeoutError);
    assert.ok(!(error instanceof GraphUnavailableError));
    assert.ok(tookMs >= 3000 && tookMs < 5000, String(tookMs));
    // The server keeps the limit itself; the client only waits a grace longer.
    testMatch.same(lost.runs, [{ timeout: 100 }]);
    assert.equal(db.native, fresh.driver);
    assert.equal(lost.closes.length, 1);
    testMatch.same(await db.execute('RETURN 1'), { rows: [] });
    assert.equal(fresh.runs.length, 1);
    await db.close();
  });

  test('[graphdb-t136] a transaction step without an answer fails in time and is not waited for again', async () => {
    const lost = fakeDriver(true);
    const fresh = fakeDriver(false);
    vi.spyOn(neo4j, 'driver').mockReturnValueOnce(lost.driver).mockReturnValueOnce(fresh.driver);
    const db = GraphdbNeo4j.create()
      .configure({ url: 'neo4j://localhost', queryTimeoutMs: 100 })
      .attach();
    await db.connect();
    const startedAt = Date.now();
    await assert.rejects(
      db.transaction((tx) => tx.execute('CREATE (n)')),
      GraphTimeoutError,
    );
    assert.ok(Date.now() - startedAt < 5000);
    assert.equal(db.native, fresh.driver);
    await db.close();
  });
});

describe('integers of the rows', () => {
  afterEach(() => {
    graphs.$testReset();
    vi.restoreAllMocks();
  });

  /** A fake driver whose query answers one record holding `row`; `configs` gets each driver config. */
  function rowDriver(
    row: Record<string, unknown>,
    configs: unknown[],
  ): (url: string, auth: unknown, config: unknown) => ReturnType<typeof neo4j.driver> {
    return (_url, _auth, given) => {
      configs.push(given);
      const record = { toObject: () => row };
      const session = {
        run: () => Promise.resolve({ records: [record] }),
        close: () => Promise.resolve(),
      };
      return {
        verifyConnectivity: () => Promise.resolve({}),
        session: () => session,
        close: () => Promise.resolve(),
      } as unknown as ReturnType<typeof neo4j.driver>;
    };
  }

  const { Node, Relationship, Date: CypherDate, Point } = neo4j.types;

  test('[graphdb-t137] safe integers come as numbers, larger and smaller ones as text, in lists, maps and graph values', async () => {
    const configs: unknown[] = [];
    const big = neo4j.int('9007199254740993');
    vi.spyOn(neo4j, 'driver').mockImplementation(
      rowDriver(
        {
          small: neo4j.int(42),
          big,
          negative: neo4j.int('-9007199254740993'),
          list: [neo4j.int(1), big],
          map: { n: neo4j.int(2), big },
          node: new Node(neo4j.int(7), ['P'], { id: big, age: neo4j.int(30) }, 'e7'),
          edge: new Relationship(
            neo4j.int(1),
            neo4j.int(7),
            neo4j.int(8),
            'K',
            { w: big },
            'r1',
            'e7',
            'e8',
          ),
          ratio: 0.5,
          name: 'x',
        },
        configs,
      ),
    );
    const db = GraphdbNeo4j.create().configure({ url: 'neo4j://localhost' }).attach();
    await db.connect();
    const row = (await db.execute('RETURN 1')).rows[0] ?? {};
    assert.equal(row['small'], 42);
    assert.equal(row['big'], '9007199254740993');
    assert.equal(row['negative'], '-9007199254740993');
    testMatch.same(row['list'], [1, '9007199254740993']);
    testMatch.same(row['map'], { n: 2, big: '9007199254740993' });
    const node = row['node'] as InstanceType<typeof Node>;
    assert.equal(neo4j.isNode(node), true);
    assert.equal(node.identity, 7);
    testMatch.same(node.properties, { id: '9007199254740993', age: 30 });
    assert.equal(node.elementId, 'e7');
    const edge = row['edge'] as InstanceType<typeof Relationship>;
    assert.equal(neo4j.isRelationship(edge), true);
    assert.equal(edge.start, 7);
    assert.equal(edge.end, 8);
    testMatch.same(edge.properties, { w: '9007199254740993' });
    assert.equal(row['ratio'], 0.5);
    assert.equal(row['name'], 'x');
    // The driver reads integers whole; the rows turn them.
    assert.equal((configs[0] as Record<string, unknown>)['disableLosslessIntegers'], undefined);
    await db.close();
  });

  test('[graphdb-t138] temporal and spatial values keep their class with number fields, frozen as before', async () => {
    vi.spyOn(neo4j, 'driver').mockImplementation(
      rowDriver(
        {
          day: new CypherDate(neo4j.int(2026), neo4j.int(11), neo4j.int(16)),
          at: new Point(neo4j.int(4326), 1.5, 2.5),
        },
        [],
      ),
    );
    const db = GraphdbNeo4j.create().configure({ url: 'neo4j://localhost' }).attach();
    await db.connect();
    const row = (await db.execute('RETURN 1')).rows[0] ?? {};
    const day = row['day'] as InstanceType<typeof CypherDate>;
    assert.equal(neo4j.isDate(day), true);
    assert.equal(day.year, 2026);
    assert.equal(day.month, 11);
    assert.equal(day.day, 16);
    assert.equal(day.toString(), '2026-11-16');
    assert.equal(Object.isFrozen(day), true);
    const at = row['at'] as InstanceType<typeof Point>;
    assert.equal(neo4j.isPoint(at), true);
    assert.equal(at.srid, 4326);
    assert.equal(at.x, 1.5);
    await db.close();
  });

  test('[graphdb-t139] .native({ disableLosslessIntegers: false }) keeps the Integers; true is passed on', async () => {
    const configs: unknown[] = [];
    vi.spyOn(neo4j, 'driver').mockImplementation(rowDriver({ big: neo4j.int(5) }, configs));
    const db = GraphdbNeo4j.create('kept')
      .configure({ url: 'neo4j://localhost' })
      .native({ disableLosslessIntegers: false })
      .attach();
    await db.connect();
    const row = (await db.execute('RETURN 1')).rows[0] ?? {};
    assert.equal(neo4j.isInt(row['big']), true);
    await db.close();
    const lossy = GraphdbNeo4j.create('lossy')
      .configure({ url: 'neo4j://localhost' })
      .native({ disableLosslessIntegers: true })
      .attach();
    await lossy.connect();
    assert.equal((configs[1] as Record<string, unknown>)['disableLosslessIntegers'], true);
    await lossy.close();
  });
});

describe('streams without a server', () => {
  afterEach(() => {
    graphs.$testReset();
    vi.restoreAllMocks();
  });

  test('[graphdb-t228] a stream pulls with fetchSize, cancels its result when the reader breaks off and closes its session; a failed pull closes it too', async () => {
    const sessions: { config: Record<string, unknown>; isClosed: boolean }[] = [];
    const state = { pulled: 0, canceled: 0, failAt: 0 };
    const driver = {
      verifyConnectivity: () => Promise.resolve({}),
      session: (sessionConfig: Record<string, unknown>) => {
        const session = { config: sessionConfig, isClosed: false };
        sessions.push(session);
        return {
          run: () => ({
            [Symbol.asyncIterator]: () => ({
              next: () => {
                state.pulled += 1;
                if (state.pulled === state.failAt) {
                  return Promise.reject(
                    Object.assign(new Error('gone'), { code: 'ServiceUnavailable' }),
                  );
                }
                return Promise.resolve({
                  done: false,
                  value: { toObject: () => ({ stop: state.pulled }) },
                });
              },
              return: () => {
                state.canceled += 1;
                return Promise.resolve({ done: true, value: undefined });
              },
            }),
          }),
          close: () => {
            session.isClosed = true;
            return Promise.resolve();
          },
        };
      },
      close: () => Promise.resolve(),
    };
    vi.spyOn(neo4j, 'driver').mockReturnValue(driver as unknown as ReturnType<typeof neo4j.driver>);
    const db = GraphdbNeo4j.create()
      .configure({ url: 'neo4j://localhost', streamBatchRows: 250 })
      .attach();
    await db.connect();
    // The stops of a courier's route in Velo, an answer without an end here.
    for await (const row of db.stream<{ stop: number }>('MATCH (s:Stop) RETURN s.no AS stop')) {
      if (row.stop === 3) {
        break;
      }
    }
    assert.equal(state.pulled, 3);
    assert.equal(state.canceled, 1);
    testMatch.like(sessions[0], { config: { fetchSize: 250 }, isClosed: true });
    state.pulled = 0;
    state.failAt = 2;
    const error = await testTool.rejectionOf(
      (async () => {
        for await (const row of db.stream('MATCH (s:Stop) RETURN s.no AS stop')) {
          assert.ok(row);
        }
      })(),
    );
    assert.ok(error instanceof GraphUnavailableError);
    testMatch.like(error.params, { op: 'stream' });
    // A result that failed is not canceled again; its session is closed.
    assert.equal(state.canceled, 1);
    testMatch.like(sessions[1], { isClosed: true });
    await db.close();
  });
});
