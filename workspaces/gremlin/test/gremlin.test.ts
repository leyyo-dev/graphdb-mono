import { once } from 'node:events';
import { Agent, type ClientRequest } from 'node:http';
import { createServer, type Socket } from 'node:net';
import { Readable } from 'node:stream';
import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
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
import {
  GRAPHDB_GREMLIN_CONFIG,
  GRAPHDB_GREMLIN_DEFAULT_REQUEST_TIMEOUT_MS,
  GraphdbGremlin,
  GraphdbGremlinConfig,
} from '@leyyo/graphdb-gremlin';
import { gremlin } from '@leyyo/graphdb-gremlin/sdk';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a real server when GRAPHDB_GREMLIN_URL is set (ws://host:8182/gremlin, with GRAPHDB_GREMLIN_USER,
// _PASSWORD and _DATABASE as the server needs); skipped otherwise.
const env = testTool.envOf('GRAPHDB_GREMLIN');
const url = env['url'];
const server = { ...env, url: url ?? '' };

/** Why the plain TinkerGraph skips the writes of the records. */
const NO_COMPARE_AND_SET =
  'TinkerGraph has no transactions, so setRecordIf cannot write atomically and refuses (leyyo.graphdb.no-compare-and-set)';

/** A vertex id of the scope: TinkerGraph refuses a second vertex of the same id. */
const vertexId = (scope: string, id: number): number =>
  (Number(scope.split('x')[1] ?? '0') % 1_000_000) * 1000 + id;

describe.skipIf(url === undefined)('Gremlin server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/graphdb-gremlin',
    target: 'Apache TinkerPop Gremlin Server 3.7.3, TinkerGraph (tinkerpop/gremlin-server:3.7.3)',
    kind: 'container',
  });
  graphSuite(2, {
    // Batches of 3 rows, so the streams of the suite read several batches from the server.
    attach: (name) =>
      GraphdbGremlin.create(name)
        .configure({ ...server, streamBatchRows: 3 })
        .attach(),
    dialect: {
      cleanup: async (db, scope) => {
        await db.execute('g.V().hasLabel(lbl).drop()', { lbl: scope });
      },
      insert: async (db, scope, row) => {
        await db.execute(
          "g.addV(lbl).property(T.id, vid).property('rid', rid).property('name', nm)",
          { lbl: scope, vid: vertexId(scope, row.id), rid: row.id, nm: row.name },
        );
      },
      selectAll: async (db, scope) =>
        (
          await db.execute<Map<string, unknown>>(
            "g.V().hasLabel(lbl).order().by('rid').project('id', 'name').by('rid').by('name')",
            { lbl: scope },
          )
        ).rows.map((r): GraphSuiteRow => ({
          id: r.get('id') as number,
          name: r.get('name') as string,
        })),
      streamAll: async function* (db, scope) {
        const rows = db.stream<Map<string, unknown>>(
          "g.V().hasLabel(lbl).order().by('rid').project('id', 'name').by('rid').by('name')",
          { lbl: scope },
        );
        for await (const r of rows) {
          yield { id: r.get('id') as number, name: r.get('name') as string };
        }
      },
      rename: async (db, scope, row) => {
        await db.execute("g.V().hasLabel(lbl).has('rid', rid).property(single, 'name', nm)", {
          lbl: scope,
          rid: row.id,
          nm: row.name,
        });
      },
      wrong: 'g.V(.count()',
      hasConstraints: true,
      // TinkerGraph (ly-gremlin) has no transactions: transaction refuses with a developer error.
      transaction: false,
    },
    gaps: {
      '6.1': NO_COMPARE_AND_SET,
      '6.2': NO_COMPARE_AND_SET,
      '6.3': NO_COMPARE_AND_SET,
      '6.4': NO_COMPARE_AND_SET,
    },
  });

  describe('records without transactions', () => {
    test('[graphdb-t100] setRecordIf is a developer error and writes nothing; getRecord still reads', async () => {
      const db = GraphdbGremlin.create(`records-2-${String(Date.now())}`)
        .configure(server)
        .attach();
      await db.connect();
      try {
        const key = `records:${String(Date.now())}`;
        assert.equal(await db.getRecord(key), undefined);
        assert.equal(
          await testTool.rejectionCodeOf(db.setRecordIf(key, undefined, 'pod-a')),
          'leyyo.graphdb.no-compare-and-set',
        );
        const { rows } = await db.execute<number>(
          "g.V().has('LeyyoRecord', 'key', within(k, '#guard')).count()",
          { k: key },
        );
        assert.equal(Number(rows[0]), 0);
      } finally {
        await db.close();
      }
    });
  });
});

// A graph with transactions: GRAPHDB_GREMLIN_TX_URL (ly-gremlin-tx, TinkerTransactionGraph).
const txEnv = testTool.envOf('GRAPHDB_GREMLIN_TX');
const txServer = { ...txEnv, url: txEnv['url'] ?? '' };

describe.skipIf(txEnv['url'] === undefined)('Gremlin server with transactions', () => {
  vitestKit.useRealRun({
    package: '@leyyo/graphdb-gremlin',
    target:
      'Apache TinkerPop Gremlin Server 3.7.3, TinkerTransactionGraph (tinkerpop/gremlin-server:3.7.3)',
    kind: 'container',
  });
  graphSuite(4, {
    attach: (name) => GraphdbGremlin.create(name).configure(txServer).attach(),
    dialect: {
      cleanup: async (db, scope) => {
        await db.execute('g.V().hasLabel(lbl).drop()', { lbl: scope });
      },
      insert: async (db, scope, row) => {
        await db.execute(
          "g.addV(lbl).property(T.id, vid).property('rid', rid).property('name', nm)",
          { lbl: scope, vid: vertexId(scope, row.id), rid: row.id, nm: row.name },
        );
      },
      selectAll: async (db, scope) =>
        (
          await db.execute<Map<string, unknown>>(
            "g.V().hasLabel(lbl).order().by('rid').project('id', 'name').by('rid').by('name')",
            { lbl: scope },
          )
        ).rows.map((r): GraphSuiteRow => ({
          id: r.get('id') as number,
          name: r.get('name') as string,
        })),
      streamAll: async function* (db, scope) {
        const rows = db.stream<Map<string, unknown>>(
          "g.V().hasLabel(lbl).order().by('rid').project('id', 'name').by('rid').by('name')",
          { lbl: scope },
        );
        for await (const r of rows) {
          yield { id: r.get('id') as number, name: r.get('name') as string };
        }
      },
      rename: async (db, scope, row) => {
        await db.execute("g.V().hasLabel(lbl).has('rid', rid).property(single, 'name', nm)", {
          lbl: scope,
          rid: row.id,
          nm: row.name,
        });
      },
      wrong: 'g.V(.count()',
      hasConstraints: true,
      transaction: () => ({}),
    },
  });

  describe('records with transactions', () => {
    test('[graphdb-t101] a guard removed from the graph is added again by the next write', async () => {
      const db = GraphdbGremlin.create(`records-4-${String(Date.now())}`)
        .configure(txServer)
        .attach();
      await db.connect();
      const guards = async (): Promise<number> =>
        Number(
          (await db.execute<number>("g.V().has('LeyyoRecord', 'key', '#guard').count()")).rows[0],
        );
      try {
        const key = `records:${String(Date.now())}`;
        assert.equal(await db.setRecordIf(key, undefined, 'pod-a'), true);
        await db.execute("g.V().has('LeyyoRecord', 'key', '#guard').drop()");
        assert.equal(await guards(), 0);
        assert.equal(await db.setRecordIf(key, 'pod-a', 'pod-b'), true);
        assert.equal(await guards(), 1);
        assert.equal(await db.getRecord(key), 'pod-b');
        assert.equal(await db.setRecordIf(key, 'pod-b', undefined), true);
      } finally {
        await db.close();
      }
    });
  });
});

describe('error mapping', () => {
  afterEach(() => {
    graphs.$testReset();
  });

  /** An error as gremlin gives it for an answer of the server. */
  const responseError = (statusCode: number, message = 'failed'): Error =>
    Object.assign(new Error(message), { statusCode });

  test('[graphdb-t102] maps the status codes and the messages of the providers', () => {
    const db = GraphdbGremlin.create().configure({ url: 'ws://localhost:8182/gremlin' }).attach();
    const cases: [Error, abstract new (...args: never[]) => object][] = [
      [responseError(597, 'Vertex with id already exists: 1'), GraphConstraintError],
      [
        responseError(500, 'Adding this property for key [id] violates a uniqueness constraint'),
        GraphConstraintError,
      ],
      [responseError(500, '{"code":"ConcurrentModificationException"}'), GraphConflictError],
      [responseError(597, 'startup failed: unexpected token'), GraphQueryError],
      [responseError(498), GraphQueryError],
      [responseError(401), GraphAuthenticationError],
      [responseError(598), GraphTimeoutError],
      [responseError(500), GraphDatabaseError],
      [
        Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
        GraphUnavailableError,
      ],
      [
        Object.assign(new Error('getaddrinfo EAI_AGAIN db'), { code: 'EAI_AGAIN' }),
        GraphUnavailableError,
      ],
    ];
    for (const [error, cls] of cases) {
      assert.ok(db.mapError(error) instanceof cls, error.message);
    }
  });

  test('[graphdb-t103] a server that cannot be reached stops connect', async () => {
    const db = GraphdbGremlin.create().configure({ url: 'ws://127.0.0.1:1/gremlin' }).attach();
    await assert.rejects(db.connect(), GraphUnavailableError);
    assert.equal(db.isConnected, false);
  });

  test('[graphdb-t104] the status decides first; a script error is never a conflict for a word in it', () => {
    const db = GraphdbGremlin.create().configure({ url: 'ws://localhost:8182/gremlin' }).attach();
    const cases: [Error, abstract new (...args: never[]) => object][] = [
      [responseError(597, 'No such property: lock for class: Script1'), GraphQueryError],
      [responseError(597, 'conflict is not defined'), GraphQueryError],
      [responseError(498, 'duplicate binding: lock'), GraphQueryError],
      [responseError(403, 'Vertex already exists'), GraphAuthenticationError],
      [responseError(429, 'throttled'), GraphQuotaError],
      [responseError(595, 'fail step'), GraphDatabaseError],
      [responseError(597, 'PermanentLockingException: lock expired'), GraphConflictError],
      [responseError(500, 'Conflict: element modified in another transaction'), GraphConflictError],
    ];
    for (const [error, cls] of cases) {
      assert.ok(db.mapError(error) instanceof cls, error.message);
    }
  });
});

describe('sessions without a server', () => {
  afterEach(() => {
    graphs.$testReset();
    vi.restoreAllMocks();
  });

  /** A result set of gremlin with one item. */
  const resultOf = (item: unknown) => new gremlin.driver.ResultSet([item]);

  /** A connection on a fake client: open always works, submit answers with `submit`. */
  async function opened(submit: (script: string) => Promise<unknown>) {
    const proto = gremlin.driver.Client.prototype;
    const opens = vi.spyOn(proto, 'open').mockResolvedValue(undefined);
    const closes = vi.spyOn(proto, 'close').mockResolvedValue(undefined);
    vi.spyOn(proto, 'submit').mockImplementation((script) =>
      script === 'g.inject(1)' ? Promise.resolve(resultOf(1)) : (submit(String(script)) as never),
    );
    const db = GraphdbGremlin.create().configure({ url: 'ws://127.0.0.1:1/gremlin' }).attach();
    await db.connect();
    return { db, opens, closes };
  }

  test('[graphdb-t105] a session that cannot open is closed', async () => {
    const { db, opens, closes } = await opened(() => Promise.resolve(resultOf(true)));
    const sessions: unknown[] = [];
    opens.mockImplementation(function (this: unknown) {
      sessions.push(this);
      return Promise.reject(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
    });
    closes.mockClear();
    await assert.rejects(
      db.transaction(() => Promise.resolve(1)),
      GraphUnavailableError,
    );
    assert.equal(sessions.length, 1);
    assert.ok(closes.mock.contexts.includes(sessions[0]));
  });

  test('[graphdb-t106] a network failure of the transactions question is not kept; an answer is', async () => {
    let calls = 0;
    const { db } = await opened((script) => {
      if (script.startsWith('graph.features()')) {
        calls++;
        return calls === 1
          ? Promise.reject(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))
          : Promise.resolve(resultOf(false));
      }
      return Promise.resolve(resultOf(1));
    });
    await assert.rejects(
      db.transaction(() => Promise.resolve(1)),
      GraphUnavailableError,
    );
    await assert.rejects(
      db.transaction(() => Promise.resolve(1)),
      testMatch.error({ code: 'leyyo.graphdb.no-transactions' }),
    );
    await assert.rejects(
      db.transaction(() => Promise.resolve(1)),
      testMatch.error({ code: 'leyyo.graphdb.no-transactions' }),
    );
    assert.equal(calls, 2);
  });
});

describe.skipIf(txEnv['url'] === undefined)('sessions', () => {
  vitestKit.useRealRun({
    package: '@leyyo/graphdb-gremlin',
    target:
      'Apache TinkerPop Gremlin Server 3.7.3, TinkerTransactionGraph (tinkerpop/gremlin-server:3.7.3)',
    kind: 'container',
  });
  afterEach(() => {
    graphs.$testReset();
  });

  test('[graphdb-t107] a write of a transaction is seen inside it, outside only once committed', async () => {
    const db = GraphdbGremlin.create('gremlin-tx-isolation').configure(txServer).attach();
    await db.connect();
    const label = `iso${String(Date.now())}`;
    const count = async (executor: Pick<typeof db, 'execute'>): Promise<number> =>
      Number(
        (await executor.execute<number>('g.V().hasLabel(lbl).count()', { lbl: label })).rows[0],
      );
    try {
      await db.transaction(async (tx) => {
        await tx.execute('g.addV(lbl)', { lbl: label });
        assert.equal(await count(tx), 1);
        assert.equal(await count(db), 0);
      });
      assert.equal(await count(db), 1);
    } finally {
      await db.execute('g.V().hasLabel(lbl).drop()', { lbl: label });
    }
  });
});

describe('streams without a server', () => {
  afterEach(() => {
    graphs.$testReset();
    vi.restoreAllMocks();
  });

  test('[graphdb-t229] a stream asks for batches of streamBatchRows, gives the items of each result set and destroys its readable when the reader breaks off or the server fails', async () => {
    const proto = gremlin.driver.Client.prototype;
    vi.spyOn(proto, 'open').mockResolvedValue(undefined);
    vi.spyOn(proto, 'close').mockResolvedValue(undefined);
    vi.spyOn(proto, 'submit').mockResolvedValue(new gremlin.driver.ResultSet([1]));
    const readables: Readable[] = [];
    const requests: unknown[] = [];
    /** What the next stream of the server fails with after its first batch. */
    const server: { failure?: Error } = {};
    vi.spyOn(proto, 'stream').mockImplementation((_script, _bindings, options) => {
      requests.push(options);
      const fail = server.failure;
      const readable = Readable.from(
        (async function* () {
          // The stops of a courier's route in Velo, two per batch of the server.
          yield new gremlin.driver.ResultSet(['stop-1', 'stop-2']);
          await Promise.resolve();
          if (fail !== undefined) {
            throw fail;
          }
          yield new gremlin.driver.ResultSet(['stop-3', 'stop-4']);
          yield new gremlin.driver.ResultSet(['stop-5']);
        })(),
      );
      readables.push(readable);
      return readable;
    });
    const db = GraphdbGremlin.create()
      .configure({ url: 'ws://127.0.0.1:1/gremlin', streamBatchRows: 2, queryTimeoutMs: 4000 })
      .attach();
    await db.connect();
    const read: string[] = [];
    for await (const stop of db.stream<string>('g.V().hasLabel(lbl).values(n)', { lbl: 'Stop' })) {
      read.push(stop);
      if (stop === 'stop-3') {
        break;
      }
    }
    testMatch.same(read, ['stop-1', 'stop-2', 'stop-3']);
    testMatch.same(requests, [{ evaluationTimeout: 4000, batchSize: 2 }]);
    assert.equal(readables[0]?.destroyed, true);
    server.failure = Object.assign(new Error('Server error: timed out (598)'), {
      statusCode: 598,
    });
    const error = await testTool.rejectionOf(
      (async () => {
        for await (const stop of db.stream<string>('g.V().values(n)')) {
          read.push(stop);
        }
      })(),
    );
    assert.ok(error instanceof GraphTimeoutError);
    testMatch.like(error.params, { op: 'stream' });
    assert.equal(readables[1]?.destroyed, true);
    await db.close();
  });
});

describe('request timeout', () => {
  afterEach(() => {
    graphs.$testReset();
    config.$testReset();
    vi.restoreAllMocks();
  });

  const never = (): Promise<never> => new Promise<never>(() => undefined);

  test('[graphdb-t108] GRAPHDB_GREMLIN_REQUEST_TIMEOUT_MS is 60000 by default and read from the config', () => {
    assert.equal(GRAPHDB_GREMLIN_DEFAULT_REQUEST_TIMEOUT_MS, 60_000);
    config.load({ sources: [testTool.source({ GRAPHDB_GREMLIN_URL: 'ws://db:8182/gremlin' })] });
    assert.equal(config.get(GraphdbGremlinConfig).requestTimeoutMs, 60_000);
    config.$testReset();
    config.load({
      sources: [
        testTool.source({
          GRAPHDB_GREMLIN_URL: 'ws://db:8182/gremlin',
          GRAPHDB_GREMLIN_REQUEST_TIMEOUT_MS: '250',
        }),
      ],
    });
    assert.equal(config.get(GraphdbGremlinConfig).requestTimeoutMs, 250);
  });

  test('[graphdb-t109] a request without an answer fails in time with GraphTimeoutError; the client is replaced', async () => {
    const proto = gremlin.driver.Client.prototype;
    vi.spyOn(proto, 'open').mockResolvedValue(undefined);
    const closes = vi.spyOn(proto, 'close').mockResolvedValue(undefined);
    const lost = new Set<unknown>();
    const submits = vi.spyOn(proto, 'submit').mockImplementation(function (this: unknown) {
      return lost.has(this)
        ? (never() as never)
        : (Promise.resolve(new gremlin.driver.ResultSet([1])) as never);
    });
    const db = GraphdbGremlin.create('lost')
      .configure({ url: 'ws://127.0.0.1:1/gremlin', requestTimeoutMs: 100 })
      .attach();
    await db.connect();
    const first = db.native;
    lost.add(first);
    const startedAt = Date.now();
    const error = await testTool.rejectionOf(() => db.execute('g.V().count()'));
    assert.ok(error instanceof GraphTimeoutError);
    assert.ok(!(error instanceof GraphUnavailableError));
    assert.ok(Date.now() - startedAt < 1000);
    assert.notEqual(db.native, first);
    assert.ok(closes.mock.contexts.includes(first));
    submits.mockClear();
    testMatch.same(await db.execute('g.V().count()'), { rows: [1] });
    assert.equal(submits.mock.contexts[0], db.native);
  });

  test('[graphdb-t110] the ping, the transactions question and a commit are bounded too', async () => {
    const proto = gremlin.driver.Client.prototype;
    vi.spyOn(proto, 'open').mockResolvedValue(undefined);
    vi.spyOn(proto, 'close').mockResolvedValue(undefined);
    let isLost = false;
    vi.spyOn(proto, 'submit').mockImplementation((script) => {
      if (isLost || String(script) === 'g.tx().commit()') {
        return never() as never;
      }
      return Promise.resolve(new gremlin.driver.ResultSet([true])) as never;
    });
    const db = GraphdbGremlin.create('bounded')
      .configure({ url: 'ws://127.0.0.1:1/gremlin', requestTimeoutMs: 100 })
      .attach();
    await db.connect();
    await assert.rejects(
      db.transaction(() => Promise.resolve(1)),
      GraphTimeoutError,
    );
    isLost = true;
    await assert.rejects(db.ping(), GraphTimeoutError);
    await assert.rejects(
      db.transaction(() => Promise.resolve(1)),
      GraphTimeoutError,
    );
  });

  test('[graphdb-t111] the request timeout is never shorter than queryTimeoutMs and 5 seconds; 0 is off', async () => {
    const proto = gremlin.driver.Client.prototype;
    vi.spyOn(proto, 'open').mockResolvedValue(undefined);
    vi.spyOn(proto, 'close').mockResolvedValue(undefined);
    let isLost = false;
    vi.spyOn(proto, 'submit').mockImplementation(
      () => (isLost ? never() : Promise.resolve(new gremlin.driver.ResultSet([1]))) as never,
    );
    const outcome = async (db: GraphdbGremlin): Promise<string> =>
      Promise.race([
        db.execute('g.V()').then(
          () => 'answered',
          (e: unknown) => (e instanceof GraphTimeoutError ? 'timeout' : 'failed'),
        ),
        new Promise<string>((resolve) =>
          setTimeout(() => {
            resolve('waiting');
          }, 300),
        ),
      ]);
    const slow = GraphdbGremlin.create('slow')
      .configure({ url: 'ws://127.0.0.1:1/gremlin', requestTimeoutMs: 100, queryTimeoutMs: 1000 })
      .attach();
    const off = GraphdbGremlin.create('off')
      .configure({ url: 'ws://127.0.0.1:1/gremlin', requestTimeoutMs: 0 })
      .attach();
    await slow.connect();
    await off.connect();
    isLost = true;
    assert.equal(await outcome(slow), 'waiting');
    assert.equal(await outcome(off), 'waiting');
  });

  test('[graphdb-t112] opening on a server that never answers the handshake fails in time', async () => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.on('error', () => undefined);
      socket.resume();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    try {
      const db = GraphdbGremlin.create('silent')
        .configure({ url: `ws://127.0.0.1:${String(port)}/gremlin`, requestTimeoutMs: 200 })
        .attach();
      const startedAt = Date.now();
      await assert.rejects(db.connect(), GraphTimeoutError);
      assert.ok(Date.now() - startedAt < 2000);
      await vi.waitFor(
        () => {
          assert.ok([...sockets].every((socket) => socket.destroyed));
        },
        { timeout: 500 },
      );
    } finally {
      for (const socket of sockets) {
        socket.destroy();
      }
      await new Promise<void>((resolve) =>
        server.close(() => {
          resolve();
        }),
      );
    }
  });

  test('[graphdb-t197] shutdown closes the upgrade socket through the supplied HTTP agent', async () => {
    const agent = new Agent();
    const createConnection = vi.spyOn(agent, 'createConnection');
    try {
      assert.equal(await checkCancelledSocket('ws', agent), true);
      assert.equal(createConnection.mock.calls.length, 1);
    } finally {
      agent.destroy();
    }
  });

  test('[graphdb-t198] shutdown closes the socket during the TLS handshake', async () => {
    const closed = await checkCancelledSocket('wss');
    assert.equal(closed, true);
  });

  test('[graphdb-t199] shutdown closes a rejected upgrade whose response body stalls', async () => {
    const closed = await checkCancelledSocket('ws', undefined, true);
    assert.equal(closed, true);
  });

  test('[graphdb-t113] the server stops a script before the client gives up: queryTimeoutMs, else the request timeout less a grace', async () => {
    const proto = gremlin.driver.Client.prototype;
    vi.spyOn(proto, 'open').mockResolvedValue(undefined);
    vi.spyOn(proto, 'close').mockResolvedValue(undefined);
    const submits = vi
      .spyOn(proto, 'submit')
      .mockImplementation(() => Promise.resolve(new gremlin.driver.ResultSet([1])) as never);
    const evaluationOf = async (options: Record<string, number>): Promise<unknown> => {
      const db = GraphdbGremlin.create()
        .configure({ url: 'ws://127.0.0.1:1/gremlin', ...options })
        .attach();
      await db.connect();
      submits.mockClear();
      await db.execute('g.V()');
      graphs.$testReset();
      return (submits.mock.calls[0]?.[2] as { evaluationTimeout?: number } | undefined)
        ?.evaluationTimeout;
    };
    assert.equal(await evaluationOf({}), 55_000);
    assert.equal(await evaluationOf({ requestTimeoutMs: 3000 }), 2700);
    assert.equal(await evaluationOf({ queryTimeoutMs: 1000 }), 1000);
    assert.equal(await evaluationOf({ requestTimeoutMs: 0 }), undefined);
  });

  test('[graphdb-t114] a request timeout out of its range is refused at the open', async () => {
    const db = GraphdbGremlin.create()
      .configure({ url: 'ws://127.0.0.1:1/gremlin', requestTimeoutMs: -1 })
      .attach();
    assert.equal(await testTool.rejectionCodeOf(db.connect()), 'leyyo.graphdb.invalid-option');
  });
});

describe('transport policy (common-1660)', () => {
  /** Loads a config of `environment` with `env`, reset after the test. */
  function load(environment: string, env: Record<string, string> = {}): void {
    config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...env })] });
    onTestFinished(() => {
      graphs.$testReset();
      config.$testReset();
      transportPolicy.$testReset();
    });
  }

  test('[graphdb-t174] off loopback ws:// or unverified wss:// is refused at attach in production; wss:// goes', () => {
    load('production');
    assert.equal(
      testTool.codeOf(() =>
        GraphdbGremlin.create()
          .configure({ url: 'ws://graph.internal:8182/gremlin', user: 'u', password: 'p' })
          .attach(),
      ),
      'leyyo.core.transport.refused',
    );
    assert.equal(
      testTool.codeOf(() =>
        GraphdbGremlin.create()
          .configure({ url: 'wss://graph.internal:8182/gremlin' })
          .native({ rejectUnauthorized: false })
          .attach(),
      ),
      'leyyo.core.transport.refused',
    );
    GraphdbGremlin.create().configure({ url: 'wss://graph.internal:8182/gremlin' }).attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[graphdb-t175] an exception with a reason is accepted in production, from the options or GRAPHDB_GREMLIN_INSECURE_REASON', () => {
    load('production', {
      GRAPHDB_GREMLIN_URL: 'ws://graph.internal:8182/gremlin',
      GRAPHDB_GREMLIN_INSECURE_REASON: 'mTLS by the mesh',
    });
    const db = GraphdbGremlin.create().configure(GRAPHDB_GREMLIN_CONFIG).attach();
    db.$leyyo.options();
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'gremlin', name: 'main', tls: 'none', reason: 'mTLS by the mesh' },
    ]);
    assert.equal(
      testTool.codeOf(() =>
        GraphdbGremlin.create('other')
          .configure({ url: 'ws://graph.internal:8182/gremlin', insecure: { reason: '' } })
          .attach(),
      ),
      'leyyo.core.transport.no-reason',
    );
  });
});

async function checkCancelledSocket(
  scheme: 'ws' | 'wss',
  agent?: Agent,
  partialResponse = false,
): Promise<boolean> {
  const request = Promise.withResolvers<Socket>();
  // The client has read the rejected upgrade's headers; the agent sees the handshake request.
  const responded = Promise.withResolvers<undefined>();
  let ownAgent: Agent | undefined;
  if (partialResponse) {
    ownAgent = agent === undefined ? new Agent() : undefined;
    const watched = (agent ?? ownAgent) as unknown as {
      addRequest(request: ClientRequest, options: unknown): void;
    };
    const addRequest = watched.addRequest.bind(watched);
    watched.addRequest = (clientRequest, options): void => {
      clientRequest.once('response', () => {
        responded.resolve(undefined);
      });
      addRequest(clientRequest, options);
    };
    agent ??= ownAgent;
  }
  const server = createServer((socket) => {
    socket.once('data', () => {
      if (partialResponse) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\nContent-Length: 100\r\n\r\nx');
      }
      request.resolve(socket);
    });
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  assert.ok(address !== null && typeof address !== 'string');
  const db = GraphdbGremlin.create('cancel-opening')
    .configure({
      url: `${scheme}://127.0.0.1:${String(address.port)}/gremlin`,
      queryTimeoutMs: 0,
      requestTimeoutMs: 0,
    })
    .native(agent === undefined ? {} : { agent })
    .attach();
  const connecting = db.connect().catch((e: unknown) => e);
  const socket = await request.promise;
  try {
    if (partialResponse) {
      await responded.promise;
    }
    await db.close(80);
    assert.ok((await connecting) instanceof GraphUnavailableError);
    await vi.waitFor(
      () => {
        assert.equal(socket.destroyed, true);
      },
      { timeout: 500 },
    );
    return socket.destroyed;
  } finally {
    ownAgent?.destroy();
    socket.destroy();
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}
