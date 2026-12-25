import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { errorTexts, Injectable, Logger, timeLimits } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphDatabaseError,
  GRAPHDB_DEFAULT_QUERY_TIMEOUT_MS,
  GraphHost,
  GraphQueryError,
  GraphQuotaError,
  GraphTimeoutError,
  GraphUnavailableError,
  graphs,
  InjectGraph,
  type GraphdbBase,
} from '@leyyo/graphdb';
import { FakeDatabase, fakeLibraryError, OtherDatabase } from './fake.ts';

const URL = { url: 'fake://' };

afterEach(() => {
  graphs.$testReset();
});

describe('pool', () => {
  test('[graphdb-t57] gets a connection typed by its class, and checks the class', () => {
    const main = FakeDatabase.create('main').configure(URL).attach();
    assert.equal(graphs.get(FakeDatabase, 'main'), main);
    assert.equal(
      testTool.codeOf(() => graphs.get(OtherDatabase, 'main')),
      'leyyo.graphdb.wrong-class',
    );
  });
});

describe('setup', () => {
  test('[graphdb-t58] .configure() is called once and is required', () => {
    assert.equal(
      testTool.codeOf(() => FakeDatabase.create('a').configure(URL).configure(URL)),
      'leyyo.core.setup.repeated-option',
    );
    assert.equal(
      testTool.codeOf(() => FakeDatabase.create('b').attach()),
      'leyyo.graphdb.missing-options',
    );
  });
});

describe('host', () => {
  test('[graphdb-t59] a connection that cannot open stops the bootstrap with a mapped error', async () => {
    const db = FakeDatabase.create('broken')
      .configure({ ...URL, eager: true })
      .attach();
    db.failOpen = fakeLibraryError('other', 'refused');
    const error = await testTool.rejectionOf(new GraphHost().connect());
    assert.ok(error instanceof GraphDatabaseError);
    testMatch.like(error.params, {
      connection: 'broken',
      op: 'connect',
    });
  });

  test('[graphdb-t60] close waits for an open in flight and closes its client; a second connect shares it', async () => {
    const db = FakeDatabase.create('slow').configure(URL).attach();
    let release = (): void => undefined;
    db.openGate = new Promise((resolve) => {
      release = resolve;
    });
    const connecting = db.connect();
    const second = db.connect();
    const closing = db.close();
    release();
    await Promise.all([connecting, second, closing]);
    assert.equal(db.opened.length, 1);
    assert.equal(db.opened[0]?.isClosed, true);
    assert.equal(db.isConnected, false);
  });

  test('[graphdb-t61] an open over the query ceiling fails with GraphTimeoutError; its late client is closed', async () => {
    const db = FakeDatabase.create('stuck')
      .configure({ ...URL, queryTimeoutMs: 20 })
      .attach();
    let release = (): void => undefined;
    db.openGate = new Promise((resolve) => {
      release = resolve;
    });
    const error = await testTool.rejectionOf(db.connect());
    assert.ok(error instanceof GraphTimeoutError);
    testMatch.like(error.params, { connection: 'stuck', op: 'connect' });
    assert.equal(db.isConnected, false);
    release();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(db.opened.length, 1);
    assert.equal(db.opened[0]?.isClosed, true);
    assert.equal(db.isConnected, false);
  });

  test('[graphdb-t192] shutdown bounds an open even with query timeouts disabled', async () => {
    const db = FakeDatabase.create('late')
      .configure({ ...URL, queryTimeoutMs: 0 })
      .attach();
    const gate = Promise.withResolvers<undefined>();
    db.openGate = gate.promise;
    const connecting = db.connect().catch((e: unknown) => e);
    const closing = db.close(40);
    try {
      assert.equal(await timeLimits.outlasts(closing, 200), false);
      assert.ok((await connecting) instanceof GraphUnavailableError);
      assert.equal(db.isConnected, false);
      gate.resolve(undefined);
      await vi.waitFor(() => {
        assert.equal(db.opened[0]?.isClosed, true);
      });
      assert.equal(db.isConnected, false);
    } finally {
      gate.resolve(undefined);
      await closing;
    }
  });

  test('[graphdb-t193] a stalled native shutdown is given up without holding a healthy peer open; a later connect opens anew', async () => {
    const stuck = FakeDatabase.create('stalled-close').configure(URL).attach();
    const peer = FakeDatabase.create('peer').configure(URL).attach();
    await Promise.all([stuck.connect(), peer.connect()]);
    const gate = Promise.withResolvers<undefined>();
    stuck.shutGate = gate.promise;
    const closing = new GraphHost().close({
      stage: 'shutdown',
      signal: new AbortController().signal,
      timeoutMs: 80,
    });
    try {
      assert.equal(await timeLimits.outlasts(closing, 200), false);
      assert.equal(peer.isConnected, false);
      // The old client is abandoned: the next connect opens a new one at once.
      stuck.shutGate = undefined;
      await stuck.connect();
      assert.equal(stuck.isConnected, true);
      assert.equal(stuck.opened.length, 2);
      gate.resolve(undefined);
      await testTool.until(() => stuck.opened[0]?.isClosed);
      assert.equal(stuck.opened[1]?.isClosed, false);
      assert.equal(stuck.isConnected, true);
    } finally {
      gate.resolve(undefined);
      await closing;
    }
    await stuck.close();
    assert.equal(stuck.opened.at(1)?.isClosed, true);
  });

  test('[graphdb-t205] the late end of a given-up close leaves the close of a newer client alone', async () => {
    const db = FakeDatabase.create('late-shut').configure(URL).attach();
    await db.connect();
    const oldGate = Promise.withResolvers<undefined>();
    const newGate = Promise.withResolvers<undefined>();
    db.shutGate = oldGate.promise;
    await db.close(40);
    db.shutGate = newGate.promise;
    await db.connect();
    const closing = db.close();
    try {
      oldGate.resolve(undefined);
      await testTool.until(() => db.opened[0]?.isClosed);
      // The newer close still runs: it stays fenced against a new open.
      await assert.rejects(db.connect(), GraphUnavailableError);
      assert.equal(db.opened.length, 2);
      newGate.resolve(undefined);
      await closing;
      assert.equal(db.opened[1]?.isClosed, true);
    } finally {
      oldGate.resolve(undefined);
      newGate.resolve(undefined);
      await closing;
    }
  });

  test('[graphdb-t247] the abort of a shared first open ends the hanging open, so the next one connects', async () => {
    const db = FakeDatabase.create('aborted')
      .configure({ ...URL, queryTimeoutMs: 0 })
      .attach();
    const gate = Promise.withResolvers<undefined>();
    db.openGate = gate.promise;
    const controller = new AbortController();
    const opening = db.connect(controller.signal).catch((e: unknown) => e);
    controller.abort();
    assert.equal(await timeLimits.outlasts(opening, 500), false);
    assert.ok((await opening) instanceof GraphUnavailableError);
    // Already aborted: nothing opens.
    await assert.rejects(db.connect(controller.signal), GraphUnavailableError);
    assert.equal(db.opened.length, 0);
    db.openGate = undefined;
    await db.connect();
    assert.equal(db.isConnected, true);
    // The client of the hanging open arrives late: it is closed, the live one stays.
    gate.resolve(undefined);
    await vi.waitFor(() => {
      assert.equal(db.opened.length, 2);
      assert.equal(db.opened[1]?.isClosed, true);
    });
    assert.equal(db.opened[0]?.isClosed, false);
    await db.close();
    // The host hands the signal of `connections` on.
    const hosted = FakeDatabase.create('hosted')
      .configure({ ...URL, eager: true })
      .attach();
    const connect = vi.spyOn(hosted, 'connect');
    const host = new GraphHost();
    await host.connect();
    assert.ok(connect.mock.calls[0]?.[0] instanceof AbortSignal);
    await host.close();
  });

  test('[graphdb-t206] a close without a budget waits for a pending open instead of canceling it', async () => {
    const db = FakeDatabase.create('slow-open').configure(URL).attach();
    const gate = Promise.withResolvers<undefined>();
    db.openGate = gate.promise;
    const connecting = db.connect();
    const closing = db.close();
    try {
      gate.resolve(undefined);
      // The open was not canceled: it succeeds, then the close closes its client.
      await connecting;
      await closing;
      assert.equal(db.opened.length, 1);
      assert.equal(db.opened[0]?.isClosed, true);
      assert.equal(db.isConnected, false);
    } finally {
      gate.resolve(undefined);
      await closing;
    }
  });

  test('[graphdb-t62] a connection that fails to close is logged as a warning; the others still close', async () => {
    const one = FakeDatabase.create('one').configure(URL).attach();
    const two = FakeDatabase.create('two').configure(URL).attach();
    const host = new GraphHost();
    await host.connect();
    const broken = new GraphDatabaseError({ connection: 'one', op: 'close' });
    vi.spyOn(one, 'close').mockRejectedValue(broken);
    const warn = vi.fn();
    vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
      warn,
    );
    try {
      await host.close();
    } finally {
      vi.restoreAllMocks();
    }
    assert.equal(two.isConnected, false);
    testMatch.same(warn.mock.calls, [
      ['A graph connection failed to close', broken, { database: 'one' }],
    ]);
  });
});

describe('execute and errors', () => {
  test('[graphdb-t63] passes the query and its parameters to the driver', async () => {
    const db = FakeDatabase.create().configure(URL).attach();
    await db.connect();
    db.native.next = [{ id: 1 }];
    const result = await db.execute('MATCH (n {id: $id}) RETURN n.id AS id', { id: 1 });
    testMatch.same(result, { rows: [{ id: 1 }] });
    testMatch.same(db.native.calls, [
      { query: 'MATCH (n {id: $id}) RETURN n.id AS id', params: { id: 1 } },
    ]);
  });

  test('[graphdb-t64] runs nothing before connect', async () => {
    const db = FakeDatabase.create().configure(URL).attach();
    await assert.rejects(db.execute('RETURN 1'), GraphUnavailableError);
    await assert.rejects(db.ping(), GraphUnavailableError);
    assert.equal(
      testTool.codeOf(() => db.native),
      'leyyo.graphdb.not-open',
    );
  });

  test('[graphdb-t65] maps the errors of the library, the original as the cause', async () => {
    const db = FakeDatabase.create().configure(URL).attach();
    await db.connect();
    const original = fakeLibraryError('constraint', 'already exists', 'uq_id');
    db.native.next = original;
    const error = await testTool.rejectionOf(db.execute('CREATE'));
    assert.ok(error instanceof GraphConstraintError);
    testMatch.like(error.params, {
      connection: 'main',
      op: 'execute',
      constraint: 'uq_id',
    });
    assert.ok(error.$causes.includes(original));
  });

  test('[graphdb-t240] a failed constraint answers a caller with its op and no connection, driver or constraint, while the service reads them', async () => {
    const db = FakeDatabase.create().configure(URL).attach();
    await db.connect();
    db.native.next = fakeLibraryError('constraint', 'already exists', 'uq_id');
    const error = await testTool.rejectionOf(db.execute('CREATE'));
    assert.ok(error instanceof GraphConstraintError);
    testMatch.like(error.params, { connection: 'main', driver: db.tech, constraint: 'uq_id' });
    assert.ok(error.message.includes('main'));
    const json = error.toPublicJSON();
    assert.deepEqual(json.params, { op: 'execute' });
    assert.equal(json.message, 'Graph database rejected the query: a constraint failed (execute)');
    assert.equal(errorTexts.localize(error), json.message);
  });

  test('[graphdb-t241] every error class of the package keeps the same params out of an answer', () => {
    const params = {
      connection: 'main',
      driver: 'fake',
      database: 'people',
      constraint: 'uq_id',
      op: 'execute',
    };
    for (const cls of [
      GraphAuthenticationError,
      GraphConflictError,
      GraphConstraintError,
      GraphDatabaseError,
      GraphQueryError,
      GraphQuotaError,
      GraphTimeoutError,
      GraphUnavailableError,
    ]) {
      const error = new cls(params);
      assert.deepEqual(error.toPublicJSON().params, { op: 'execute' }, cls.name);
      assert.equal(error.params['constraint'], 'uq_id', cls.name);
    }
  });

  test('[graphdb-t66] a conflict is GraphConflictError with the operation the caller gives', () => {
    const db = FakeDatabase.create().configure(URL).attach();
    const error = db.mapError(fakeLibraryError('conflict', 'deadlock'), 'transfer');
    assert.ok(error instanceof GraphConflictError);
    testMatch.like(error.params, { op: 'transfer' });
  });

  test('[graphdb-t67] an unknown error is GraphDatabaseError; an error of the platform stays', () => {
    const db = FakeDatabase.create().configure(URL).attach();
    assert.ok(db.mapError(fakeLibraryError('other')) instanceof GraphDatabaseError);
    const own = new GraphUnavailableError({ connection: 'x', op: 'y' });
    assert.equal(db.mapError(own), own);
  });

  test('[graphdb-t68] ping runs the ping query of the driver', async () => {
    const db = FakeDatabase.create().configure(URL).attach();
    await db.connect();
    await db.ping();
    testMatch.same(db.native.calls, [{ query: 'PING' }]);
  });

  test('[graphdb-t69] a query is limited to 5 minutes by default; its own time wins, 0 turns it off', () => {
    const db = FakeDatabase.create().configure(URL).attach() as unknown as {
      queryTimeoutOf(options: { queryTimeoutMs?: number }): number | undefined;
    };
    const limitOf = (queryTimeoutMs?: number): number | undefined =>
      db.queryTimeoutOf(queryTimeoutMs === undefined ? {} : { queryTimeoutMs });
    assert.equal(GRAPHDB_DEFAULT_QUERY_TIMEOUT_MS, 300_000);
    assert.equal(limitOf(), 300_000);
    assert.equal(limitOf(2_000), 2_000);
    assert.equal(limitOf(0), undefined);
  });

  test('[graphdb-t70] a time limit out of its range is refused when the options are read; 0 is off', async () => {
    for (const [field, value] of [
      ['queryTimeoutMs', -1],
      ['queryTimeoutMs', 1.5],
      ['queryTimeoutMs', Number.NaN],
      ['queryTimeoutMs', Number.POSITIVE_INFINITY],
      ['queryTimeoutMs', 2_147_483_648],
      ['connectTimeoutMs', -5],
    ] as const) {
      const db = FakeDatabase.create()
        .configure({ ...URL, [field]: value })
        .attach();
      assert.equal(
        await testTool.rejectionCodeOf(() => db.connect()),
        'leyyo.graphdb.invalid-option',
        `${field} ${String(value)}`,
      );
      assert.equal(db.isConnected, false);
      graphs.$testReset();
    }
    const off = FakeDatabase.create()
      .configure({ ...URL, queryTimeoutMs: 0 })
      .attach();
    await off.connect();
    assert.equal(off.isConnected, true);
  });

  test('[graphdb-t71] the client waits for a query its time limit and a grace of 5 %, at least 1 second', () => {
    const db = FakeDatabase.create().configure(URL).attach() as unknown as {
      clientTimeoutOf(timeoutMs: number): number;
    };
    assert.equal(db.clientTimeoutOf(2_000), 3_000);
    assert.equal(db.clientTimeoutOf(300_000), 315_000);
    assert.equal(db.clientTimeoutOf(2_147_483_647), 2_147_483_647);
  });
});

describe('injection', () => {
  test('[graphdb-t72] injects a connection by its name and by its class', () => {
    @Injectable()
    class FriendService {
      @InjectGraph()
      accessor main!: GraphdbBase;
      @InjectGraph('social')
      accessor social!: GraphdbBase;
      @InjectGraph(FakeDatabase, 'social')
      accessor typed!: FakeDatabase;
      @InjectGraph(OtherDatabase, 'social')
      accessor wrong!: OtherDatabase;
    }
    const service = new FriendService();
    const main = FakeDatabase.create().configure(URL).attach();
    const social = FakeDatabase.create('social').configure(URL).attach();
    assert.equal(service.main, main);
    assert.equal(service.social, social);
    assert.equal(service.typed, social);
    assert.equal(
      testTool.codeOf(() => service.wrong),
      'leyyo.graphdb.wrong-class',
    );
  });
});
