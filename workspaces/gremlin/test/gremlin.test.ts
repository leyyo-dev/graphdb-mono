import { afterEach, describe, expect, it, vi } from 'vitest';
import { testTool } from '@leyyo/core/testing';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphDatabaseError,
  GraphQueryError,
  GraphTimeoutError,
  GraphUnavailableError,
  graphs,
} from '@leyyo/graphdb';
import { graphSuite, type GraphSuiteRow } from '@leyyo/graphdb/testing';
import { GraphdbGremlin, gremlin } from '@leyyo/graphdb-gremlin';

// Runs against a real server when GRAPHDB_GREMLIN_URL is set (ws://host:8182/gremlin, with GRAPHDB_GREMLIN_USER,
// _PASSWORD and _DATABASE as the server needs); skipped otherwise.
const env = testTool.envOf('GRAPHDB_GREMLIN');
const url = env['url'];
const server = { ...env, url: url ?? '' };

/** A vertex id of the scope: TinkerGraph refuses a second vertex of the same id. */
const vertexId = (scope: string, id: number): number =>
  (Number(scope.split('x')[1] ?? '0') % 1_000_000) * 1000 + id;

describe.skipIf(url === undefined)('[2] Gremlin server', () => {
  graphSuite(2, {
    attach: (name) => GraphdbGremlin.create(name).configure(server).attach(),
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
      rename: async (db, scope, row) => {
        await db.execute("g.V().hasLabel(lbl).has('rid', rid).property(single, 'name', nm)", {
          lbl: scope,
          rid: row.id,
          nm: row.name,
        });
      },
      wrong: 'g.V(.count()',
      hasConstraints: true,
      // TinkerGraph (my-gremlin) has no transactions: transaction refuses with a developer error.
      transaction: false,
    },
  });
});

// A graph with transactions: GRAPHDB_GREMLIN_TX_URL (my-gremlin-tx, TinkerTransactionGraph).
const txEnv = testTool.envOf('GRAPHDB_GREMLIN_TX');
const txServer = { ...txEnv, url: txEnv['url'] ?? '' };

describe.skipIf(txEnv['url'] === undefined)('[4] Gremlin server with transactions', () => {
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
});

describe('[3.1] error mapping', () => {
  afterEach(() => {
    graphs.$testReset();
  });

  /** An error as gremlin gives it for an answer of the server. */
  const responseError = (statusCode: number, message = 'failed'): Error =>
    Object.assign(new Error(message), { statusCode });

  it('[3.1.1] maps the status codes and the messages of the providers', () => {
    const db = GraphdbGremlin.create().configure({ url: 'ws://localhost:8182/gremlin' }).attach();
    const cases: [Error, unknown][] = [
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
    ];
    for (const [error, cls] of cases) {
      expect(db.mapError(error), error.message).toBeInstanceOf(cls);
    }
  });

  it('[3.1.2] a server that cannot be reached stops connect', async () => {
    const db = GraphdbGremlin.create().configure({ url: 'ws://127.0.0.1:1/gremlin' }).attach();
    await expect(db.connect()).rejects.toThrow(GraphUnavailableError);
    expect(db.isConnected).toBe(false);
  });

  it('[3.1.3] the status decides first; a script error is never a conflict for a word in it', () => {
    const db = GraphdbGremlin.create().configure({ url: 'ws://localhost:8182/gremlin' }).attach();
    const cases: [Error, unknown][] = [
      [responseError(597, 'No such property: lock for class: Script1'), GraphQueryError],
      [responseError(597, 'conflict is not defined'), GraphQueryError],
      [responseError(498, 'duplicate binding: lock'), GraphQueryError],
      [responseError(403, 'Vertex already exists'), GraphAuthenticationError],
      [responseError(429, 'throttled'), GraphTimeoutError],
      [responseError(595, 'fail step'), GraphDatabaseError],
      [responseError(597, 'PermanentLockingException: lock expired'), GraphConflictError],
      [responseError(500, 'Conflict: element modified in another transaction'), GraphConflictError],
    ];
    for (const [error, cls] of cases) {
      expect(db.mapError(error), error.message).toBeInstanceOf(cls);
    }
  });
});

describe('[3.2] sessions without a server', () => {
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

  it('[3.2.1] a session that cannot open is closed', async () => {
    const { db, opens, closes } = await opened(() => Promise.resolve(resultOf(true)));
    const sessions: unknown[] = [];
    opens.mockImplementation(function (this: unknown) {
      sessions.push(this);
      return Promise.reject(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
    });
    closes.mockClear();
    await expect(db.transaction(() => Promise.resolve(1))).rejects.toBeInstanceOf(
      GraphUnavailableError,
    );
    expect(sessions).toHaveLength(1);
    expect(closes.mock.contexts).toContain(sessions[0]);
  });

  it('[3.2.2] a network failure of the transactions question is not kept; an answer is', async () => {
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
    await expect(db.transaction(() => Promise.resolve(1))).rejects.toBeInstanceOf(
      GraphUnavailableError,
    );
    await expect(db.transaction(() => Promise.resolve(1))).rejects.toThrow(
      expect.objectContaining({ code: 'leyyo.graphdb.no-transactions' }),
    );
    await expect(db.transaction(() => Promise.resolve(1))).rejects.toThrow(
      expect.objectContaining({ code: 'leyyo.graphdb.no-transactions' }),
    );
    expect(calls).toBe(2);
  });
});

describe.skipIf(txEnv['url'] === undefined)('[5.1] sessions', () => {
  afterEach(() => {
    graphs.$testReset();
  });

  it('[5.1.1] a write of a transaction is seen inside it, outside only once committed', async () => {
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
        expect(await count(tx)).toBe(1);
        expect(await count(db)).toBe(0);
      });
      expect(await count(db)).toBe(1);
    } finally {
      await db.execute('g.V().hasLabel(lbl).drop()', { lbl: label });
    }
  });
});
