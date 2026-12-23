import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import type { ServerResponse } from 'node:http';
import { timeLimits } from '@leyyo/core';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import type { TestHttpServer } from '@leyyo/test';
import { vitestKit } from '@leyyo/test/vitest';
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
import { ResponseTimeoutError } from 'arangojs/errors';
import { GraphdbArango } from '@leyyo/graphdb-arango';
import type { Database } from '@leyyo/graphdb-arango/sdk';

// Runs against a real server when GRAPHDB_ARANGO_URL is set (http://host:8529, with GRAPHDB_ARANGO_USER,
// _PASSWORD and _DATABASE as the server needs); skipped otherwise.
const env = testTool.envOf('GRAPHDB_ARANGO');
const url = env['url'];
const server = { ...env, url: url ?? '' };

describe.skipIf(url === undefined)('ArangoDB server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/graphdb-arango',
    target: 'ArangoDB 3.12 (arangodb:3.12)',
    kind: 'container',
  });
  graphSuite(2, {
    // Batches of 3 rows, so the streams of the suite read several batches from the server.
    attach: (name) =>
      GraphdbArango.create(name)
        .configure({ ...server, streamBatchRows: 3 })
        .attach(),
    dialect: {
      prepare: async (db, scope) => {
        await (db.native as Database).createCollection(scope);
      },
      cleanup: async (db, scope) => {
        await (db.native as Database).collection(scope).drop();
      },
      insert: async (db, scope, row) => {
        await db.execute('INSERT { _key: TO_STRING(@id), id: @id, name: @name } INTO @@c', {
          '@c': scope,
          ...row,
        });
      },
      selectAll: async (db, scope) =>
        (
          await db.execute<GraphSuiteRow>(
            'FOR d IN @@c SORT d.id RETURN { id: d.id, name: d.name }',
            { '@c': scope },
          )
        ).rows,
      streamAll: (db, scope) =>
        db.stream<GraphSuiteRow>('FOR d IN @@c SORT d.id RETURN { id: d.id, name: d.name }', {
          '@c': scope,
        }),
      rename: async (db, scope, row) => {
        await db.execute('UPDATE TO_STRING(@id) WITH { name: @name } IN @@c', {
          '@c': scope,
          ...row,
        });
      },
      wrong: 'FOR d IN RETURN d',
      hasConstraints: true,
      // ArangoDB declares the collections a transaction writes; the scope is the collection.
      transaction: (scope) => ({ write: [scope] }),
    },
  });
});

describe('error mapping', () => {
  afterEach(() => {
    graphs.$testReset();
  });

  /** An error as arangojs gives it for an answer of the server. */
  const arangoError = (errorNum: number, code = 400): Error =>
    Object.assign(new Error('failed'), { isArangoError: true, errorNum, code });

  test('[graphdb-t23] maps the error numbers of ArangoDB', () => {
    const db = GraphdbArango.create().configure({ url: 'http://localhost:8529' }).attach();
    const cases: [number, abstract new (...args: never[]) => object][] = [
      [1210, GraphConstraintError],
      [1200, GraphConflictError],
      [29, GraphConflictError],
      [11, GraphAuthenticationError],
      [1501, GraphQueryError],
      [1203, GraphQueryError],
      [1500, GraphTimeoutError],
      [21, GraphTimeoutError],
      [503, GraphUnavailableError],
      [4, GraphDatabaseError],
    ];
    for (const [errorNum, cls] of cases) {
      assert.ok(db.mapError(arangoError(errorNum)) instanceof cls, String(errorNum));
    }
    assert.ok(db.mapError(arangoError(0, 401)) instanceof GraphAuthenticationError);
  });

  test('[graphdb-t24] a server that cannot be reached stops connect', async () => {
    const db = GraphdbArango.create().configure({ url: 'http://127.0.0.1:1' }).attach();
    await assert.rejects(db.connect(), GraphUnavailableError);
    assert.equal(db.isConnected, false);
  });

  test('[graphdb-t25] a timed-out request, a 403 and a 408 / 504 are not GraphUnavailableError', async () => {
    // arangojs is loaded when a connection opens; its errors come only from a loaded library.
    const loader = GraphdbArango.create('loader').configure({ url: 'http://127.0.0.1:1' }).attach();
    await assert.rejects(loader.connect(), GraphUnavailableError);
    const db = GraphdbArango.create().configure({ url: 'http://localhost:8529' }).attach();
    const timedOut = new ResponseTimeoutError(undefined, new Request('http://localhost:8529'));
    assert.ok(db.mapError(timedOut) instanceof GraphTimeoutError);
    assert.ok(db.mapError(arangoError(0, 403)) instanceof GraphAuthenticationError);
    assert.ok(db.mapError(arangoError(0, 408)) instanceof GraphTimeoutError);
    assert.ok(db.mapError(arangoError(0, 504)) instanceof GraphTimeoutError);
    assert.ok(!(db.mapError(arangoError(0, 403)) instanceof GraphUnavailableError));
  });

  test('[graphdb-t26] a 429 is GraphQuotaError (2026-11-15), not GraphUnavailableError', () => {
    const db = GraphdbArango.create().configure({ url: 'http://localhost:8529' }).attach();
    assert.ok(db.mapError(arangoError(0, 429)) instanceof GraphQuotaError);
  });
});

describe('limits against a fake server', () => {
  let fake: TestHttpServer;
  /** Whether the fake server leaves the next queries without an answer. */
  let isSilent = false;

  beforeEach(async () => {
    isSilent = false;
    fake = await vitestKit.httpServer((request) => {
      if (request.path.includes('/_api/version')) {
        return { status: 200, body: { server: 'arango', version: '3.12.0', license: 'community' } };
      }
      if (isSilent) {
        return new Promise<never>(() => undefined);
      }
      return {
        status: 201,
        body: { result: [1], hasMore: false, cached: false, error: false, code: 201 },
      };
    });
  });

  afterEach(() => {
    graphs.$testReset();
  });

  test('[graphdb-t203] shutdown cancels an ArangoDB version probe before headers arrive', async () => {
    const started = Promise.withResolvers<ServerResponse>();
    const closed = Promise.withResolvers<undefined>();
    const endpoint = await vitestKit.httpServer((_request, response) => {
      response.once('close', () => {
        closed.resolve(undefined);
      });
      started.resolve(response);
      return undefined;
    });
    const db = GraphdbArango.create('stalled-version')
      .configure({ url: endpoint.url, queryTimeoutMs: 0 })
      .attach();
    const connecting = db.connect().catch((e: unknown) => e);
    const response = await started.promise;
    try {
      await db.close(80);
      assert.ok((await connecting) instanceof GraphUnavailableError);
      assert.equal(await timeLimits.outlasts(closed.promise, 500), false);
    } finally {
      response.destroy();
    }
  });

  test('[graphdb-t204] shutdown prevents a late ArangoDB request hook from dispatching the probe', async () => {
    const entered = Promise.withResolvers<undefined>();
    const gate = Promise.withResolvers<undefined>();
    const db = GraphdbArango.create('stalled-hook')
      .configure({ url: fake.url, queryTimeoutMs: 0 })
      .native({
        beforeRequest: () => {
          entered.resolve(undefined);
          return gate.promise;
        },
      })
      .attach();
    // The driver's own open settles once the late hook has returned and the probe was decided.
    const open = vi.spyOn(db as unknown as { open(): Promise<unknown> }, 'open');
    const connecting = db.connect().catch((e: unknown) => e);
    try {
      await entered.promise;
      await db.close(80);
      assert.ok((await connecting) instanceof GraphUnavailableError);
      gate.resolve(undefined);
      const opening = open.mock.results[0]?.value as Promise<unknown>;
      await opening.then(
        () => assert.fail('the abandoned open must not succeed'),
        () => undefined,
      );
      assert.equal(fake.requests.length, 0);
    } finally {
      gate.resolve(undefined);
    }
  });

  test('[graphdb-t27] the server kills a query after queryTimeoutMs itself (maxRuntime); 0 sends none', async () => {
    const db = GraphdbArango.create().configure({ url: fake.url, queryTimeoutMs: 1500 }).attach();
    await db.connect();
    testMatch.same(await db.execute('RETURN 1'), { rows: [1] });
    const sent = fake.requests.find((r) => r.path.includes('/_api/cursor'));
    testMatch.like(sent?.body, { query: 'RETURN 1', options: { maxRuntime: 2 } });
    await db.close();
    graphs.$testReset();
    const off = GraphdbArango.create().configure({ url: fake.url, queryTimeoutMs: 0 }).attach();
    await off.connect();
    await off.execute('RETURN 2');
    const plain = fake.requests.filter((r) => r.path.includes('/_api/cursor')).at(-1);
    const options = (plain?.body as { options?: { maxRuntime?: number } } | undefined)?.options;
    assert.equal(options?.maxRuntime, undefined);
    await off.close();
  });

  test('[graphdb-t28] a query without an answer fails after its limit and a grace with GraphTimeoutError', async () => {
    const db = GraphdbArango.create().configure({ url: fake.url, queryTimeoutMs: 1000 }).attach();
    await db.connect();
    isSilent = true;
    const startedAt = Date.now();
    const error = await testTool.rejectionOf(db.execute('RETURN 1'));
    const tookMs = Date.now() - startedAt;
    assert.ok(error instanceof GraphTimeoutError);
    assert.ok(!(error instanceof GraphUnavailableError));
    assert.ok(tookMs >= 1900 && tookMs < 4000, String(tookMs));
    await db.close();
  });
});
