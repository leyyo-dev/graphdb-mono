import type { ServerResponse } from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  asl,
  config,
  DeveloperError,
  provider,
  timeLimits,
  transportPolicy,
  sourceHookTool,
  type SourceOpened,
} from '@leyyo/core';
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
  GraphdbArcade,
  type GraphdbArcadeOptions,
  type ArcadeLanguage,
} from '@leyyo/graphdb-arcade';
import type { TestHttpServer } from '@leyyo/test';
import { vitestKit } from '@leyyo/test/vitest';
import {
  HttpClientNetworkError,
  HttpClientResponseTooLargeError,
  HttpClientTimeoutError,
  httpClientMetrics,
} from '@leyyo/http';
import { FakeHttpClientProvider } from '@leyyo/http/testing';
import { FetchProvider } from '@leyyo/http-fetch';

// The drivers send through the http-client provider the application attaches.
beforeAll(() => {
  FetchProvider.create().attach();
});

afterAll(() => {
  provider.$testClear('http-client');
});

// Runs against a real server when GRAPHDB_ARCADE_URL is set (http://host:2480, with
// GRAPHDB_ARCADE_DATABASE, _USER and _PASSWORD); skipped otherwise.
const found = testTool.envOf('GRAPHDB_ARCADE');
const url = found['url'];
const server: GraphdbArcadeOptions = {
  ...found,
  url: url ?? '',
  database: found['database'] ?? '',
};

describe.skipIf(url === undefined)('ArcadeDB server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/graphdb-arcade',
    target: 'ArcadeDB (arcadedata/arcadedb:latest)',
    kind: 'container',
  });
  graphSuite(2, {
    attach: (name) => GraphdbArcade.create(name).configure(server).attach(),
    dialect: {
      prepare: async (db, scope) => {
        await db.execute(`CREATE VERTEX TYPE ${scope}`);
        await db.execute(`CREATE PROPERTY ${scope}.id INTEGER`);
        await db.execute(`CREATE INDEX ON ${scope} (id) UNIQUE`);
      },
      cleanup: async (db, scope) => {
        await db.execute(`DROP TYPE ${scope} UNSAFE`);
      },
      insert: async (db, scope, row) => {
        await db.execute(`CREATE VERTEX ${scope} SET id = :id, name = :name`, { ...row });
      },
      selectAll: async (db, scope) =>
        (await db.execute<GraphSuiteRow>(`SELECT id, name FROM ${scope} ORDER BY id`)).rows,
      streamAll: (db, scope) =>
        db.stream<GraphSuiteRow>(`SELECT id, name FROM ${scope} ORDER BY id`),
      rename: async (db, scope, row) => {
        await db.execute(`UPDATE ${scope} SET name = :name WHERE id = :id`, { ...row });
      },
      wrong: 'SELEC FROM nothing',
      hasConstraints: true,
      transaction: () => ({}),
    },
  });

  describe('languages', () => {
    afterEach(() => {
      graphs.$testReset();
    });

    test('[graphdb-t29] runs Cypher when the connection says so, and any language through native', async () => {
      const db = GraphdbArcade.create('cypher')
        .configure({ ...server, language: 'cypher' })
        .attach();
      await db.connect();
      testMatch.same((await db.execute('RETURN $n AS n', { n: 7 })).rows, [{ n: 7 }]);
      testMatch.same(await db.native.query('SELECT 1 AS one', undefined, { language: 'sql' }), [
        { one: 1 },
      ]);
      await db.ping();
      await db.close();
    });
  });
});

describe('against a fake server', () => {
  let fake: TestHttpServer;
  /** The answer to the next requests; status `0` breaks the connection while the body is sent. */
  let reply: { status: number; body: unknown };

  beforeEach(async () => {
    reply = { status: 200, body: { result: [] } };
    fake = await vitestKit.httpServer((_request, response) => {
      if (reply.status !== 0) {
        return reply;
      }
      breakBody(response);
      return undefined;
    });
  });

  afterEach(() => {
    graphs.$testReset();
  });

  test('[graphdb-t200] shutdown cancels the ArcadeDB opening probe while its HTTP body is pending', async () => {
    const started = Promise.withResolvers<ServerResponse>();
    const closed = Promise.withResolvers<undefined>();
    const endpoint = await vitestKit.httpServer((_request, response) => {
      response.once('close', () => {
        closed.resolve(undefined);
      });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{');
      started.resolve(response);
      return undefined;
    });
    const db = GraphdbArcade.create('stalled-open')
      .configure({ url: endpoint.url, database: 'kg', queryTimeoutMs: 0 })
      .attach();
    const connecting = db.connect().catch((e: unknown) => e);
    const response = await started.promise;
    try {
      await db.close(80);
      assert.ok((await connecting) instanceof GraphUnavailableError);
      assert.equal(await timeLimits.outlasts(closed.promise, 500), false);
      assert.equal(db.isConnected, false);
    } finally {
      response.destroy();
    }
  });

  /** A connection to the fake server, opened. */
  async function opened(language?: ArcadeLanguage): Promise<GraphdbArcade> {
    const db = GraphdbArcade.create()
      .configure({
        url: `${fake.url}/`,
        database: 'kg',
        user: 'root',
        password: 'secret',
        ...(language === undefined ? {} : { language }),
      })
      .attach();
    await db.connect();
    return db;
  }

  test('[graphdb-t30] sends the command, its language and parameters with basic auth', async () => {
    const db = await opened();
    reply = { status: 200, body: { result: [{ id: 1 }] } };
    testMatch.same(await db.execute('SELECT FROM V WHERE id = :id', { id: 1 }), {
      rows: [{ id: 1 }],
    });
    testMatch.same(
      fake.requests.map((r) => r.path),
      ['/api/v1/query/kg', '/api/v1/command/kg'],
    );
    assert.equal(
      fake.requests[1]?.headers.authorization,
      `Basic ${Buffer.from('root:secret').toString('base64')}`,
    );
    testMatch.same(fake.requests[1].body, {
      language: 'sql',
      command: 'SELECT FROM V WHERE id = :id',
      params: { id: 1 },
    });
  });

  test('[graphdb-t31] maps the exceptions of the server and the statuses', async () => {
    const db = await opened('cypher');
    const cases: [unknown, number, abstract new (...args: never[]) => object][] = [
      ['com.arcadedb.exception.DuplicatedKeyException', 503, GraphConstraintError],
      ['com.arcadedb.exception.ConcurrentModificationException', 500, GraphConflictError],
      ['com.arcadedb.query.sql.parser.ParseException', 400, GraphQueryError],
      ['com.arcadedb.exception.CommandParsingException', 400, GraphQueryError],
      ['com.arcadedb.server.security.ServerSecurityException', 403, GraphAuthenticationError],
      [undefined, 401, GraphAuthenticationError],
      [undefined, 503, GraphUnavailableError],
      [undefined, 429, GraphQuotaError],
      ['com.arcadedb.exception.SomethingElse', 500, GraphDatabaseError],
    ];
    for (const [exception, status, cls] of cases) {
      reply = { status, body: { error: 'failed', exception } };
      const error = await testTool.rejectionOf(db.execute('RETURN 1'));
      assert.ok(error instanceof cls, String(exception));
      testMatch.like((error as GraphDatabaseError).params, { op: 'execute' });
    }
    assert.equal((fake.requests.at(-1)?.body as { language: string }).language, 'cypher');
  });

  test('[graphdb-t32] a server that cannot be reached stops connect', async () => {
    const db = GraphdbArcade.create()
      .configure({ url: 'http://127.0.0.1:1', database: 'kg' })
      .attach();
    const error = await testTool.rejectionOf(db.connect());
    assert.ok(error instanceof GraphUnavailableError);
    testMatch.like(error.params, { op: 'connect' });
  });

  test('[graphdb-t33] an unknown language stops the attach', () => {
    assert.throws(
      () =>
        GraphdbArcade.create()
          .configure({ url: fake.url, database: 'kg', language: 'sparql' as ArcadeLanguage })
          .attach(),
      DeveloperError,
    );
  });

  test('[graphdb-t34] the hook gets the password given in options as a digest, never in clear', async () => {
    const key = { id: 'k1', secret: 'hook-key' };
    const events: SourceOpened[] = [];
    const transport = testTool.transport();
    graphs.hook({ opened: (e) => void events.push(e) }, { digestKey: key });
    graphs.hook(transport);
    const db = await opened();
    await testTool.flush();
    testMatch.like(events[0], {
      area: 'graphdb',
      tech: 'arcade',
      name: 'main',
      given: 'options',
      fields: { url: `${fake.url}/`, database: 'kg', user: 'root' },
    });
    testMatch.same(events[0]?.fields['password'], sourceHookTool.digest('secret', key));
    assert.ok(!JSON.stringify(events).includes('"secret"'));
    // A hook without a key leaves the secret out.
    testMatch.like(transport.sent[0]?.data, { omitted: ['password'] });
    assert.ok(!JSON.stringify(transport.sent).includes('"secret"'));
    await db.close();
  });

  test('[graphdb-t35] a timed-out query or a 408 / 504 is GraphTimeoutError, not unavailable', async () => {
    const db = await opened();
    const cases: [unknown, number][] = [
      ['com.arcadedb.exception.TimeoutException', 500],
      [undefined, 408],
      [undefined, 504],
    ];
    for (const [exception, status] of cases) {
      reply = { status, body: { error: 'failed', exception } };
      const error = await testTool.rejectionOf(db.execute('RETURN 1'));
      assert.ok(error instanceof GraphTimeoutError, `${String(exception)} ${String(status)}`);
      assert.ok(!(error instanceof GraphUnavailableError));
    }
    await db.close();
  });

  test('[graphdb-t36] a body that breaks while it is read is mapped to GraphUnavailableError', async () => {
    const db = await opened();
    reply = { status: 0, body: undefined };
    const error = await testTool.rejectionOf(db.execute('RETURN 1'));
    assert.ok(error instanceof GraphUnavailableError);
    testMatch.like(error.params, { op: 'execute' });
    await db.close();
  });
  test('[graphdb-t37] without an http-client provider, connect fails with a DeveloperError and its fix', async () => {
    provider.$testClear('http-client');
    try {
      const db = GraphdbArcade.create().configure({ url: fake.url, database: 'kg' }).attach();
      const error = await testTool.rejectionOf(db.connect());
      assert.ok(error instanceof DeveloperError);
      testMatch.like(error.params, { provider: 'HttpClientProvider' });
      assert.match(String(error.params['fix']), /FetchProvider\.create\(\)\.attach\(\)/);
      assert.equal(fake.requests.length, 0);
    } finally {
      FetchProvider.create().attach();
    }
  });

  test('[graphdb-t38] a timeout of the http-client provider is GraphTimeoutError, a network failure unavailable', () => {
    const db = GraphdbArcade.create().configure({ url: fake.url, database: 'kg' }).attach();
    const late = db.mapError(
      new HttpClientTimeoutError({ method: 'POST', url: fake.url }),
      'execute',
    );
    assert.ok(late instanceof GraphTimeoutError);
    testMatch.like(late.params, { op: 'execute' });
    const lost = db.mapError(new HttpClientNetworkError({ method: 'POST', url: fake.url }), 'ping');
    assert.ok(lost instanceof GraphUnavailableError);
    testMatch.like(lost.params, { op: 'ping' });
  });

  test('[graphdb-t39] an ok answer that is no JSON object fails as GraphDatabaseError, never as no rows', async () => {
    const db = await opened();
    for (const body of ['<html>proxy</html>', '[1, 2]', '"leyyo.core.PlainText"']) {
      reply = { status: 200, body };
      const error = await testTool.rejectionOf(db.execute('RETURN 1'));
      assert.ok(error instanceof GraphDatabaseError, body);
      assert.ok(!(error instanceof GraphUnavailableError), body);
      testMatch.like(error.params, { op: 'execute' });
    }
    reply = { status: 200, body: '' };
    testMatch.same(await db.execute('RETURN 1'), { rows: [] });
    await db.close();
  });

  test('[graphdb-t40] integers beyond 2^53 come as exact decimal strings, safe numbers stay numbers', async () => {
    const db = await opened();
    reply = {
      status: 200,
      body: '{"result":[{"big":9007199254740993,"low":-9007199254740993,"n":7,"x":1.5,"e":1e300}]}',
    };
    testMatch.same(await db.execute('RETURN 1'), {
      rows: [{ big: '9007199254740993', low: '-9007199254740993', n: 7, x: 1.5, e: 1e300 }],
    });
    await db.close();
  });

  test('[graphdb-t211] the requests go through an HttpClient of @leyyo/http named after the connection, as a third party', async () => {
    const counted = vi.spyOn(httpClientMetrics, 'requested');
    try {
      const db = GraphdbArcade.create('kg')
        .configure({ url: fake.url, database: 'kg', user: 'root', password: 'secret' })
        .attach();
      await db.connect();
      await asl.$test({ correlationId: 'c-211' }, () => db.execute('RETURN 1'));
      testMatch.same(
        counted.mock.calls.map(([remote, method, status]) => [remote, method, status]),
        [
          ['graphdb-arcade.kg', 'POST', '200'],
          ['graphdb-arcade.kg', 'POST', '200'],
        ],
      );
      // A database gets none of the call's context.
      assert.equal(fake.requests[1]?.headers['correlation-id'], undefined);
      await db.close();
    } finally {
      counted.mockRestore();
    }
  });

  test('[graphdb-t212] an answer beyond the maxResponseBytes of the provider fails; without one a large answer is read whole', async () => {
    const rows = Array.from({ length: 2000 }, (_, i) => ({ id: i, name: 'x'.repeat(40) }));
    const db = await opened();
    reply = { status: 200, body: { result: rows } };
    assert.equal((await db.execute('SELECT FROM V')).rows.length, 2000);
    await db.close();
    graphs.$testReset();
    provider.$testClear('http-client');
    try {
      FetchProvider.create().client({ maxResponseBytes: 1024 }).attach();
      reply = { status: 200, body: { result: [] } };
      const limited = await opened();
      reply = { status: 200, body: { result: rows } };
      const error = await testTool.rejectionOf(limited.execute('SELECT FROM V'));
      assert.ok(error instanceof HttpClientResponseTooLargeError);
      await limited.close();
    } finally {
      provider.$testClear('http-client');
      FetchProvider.create().attach();
    }
  });
});

describe('transport of the HttpClient', () => {
  afterEach(() => {
    graphs.$testReset();
    config.$testReset();
    transportPolicy.$testReset();
    provider.$testClear('http-client');
    FetchProvider.create().attach();
  });

  test('[graphdb-t213] the insecure reason of the connection reaches its HttpClient, so a plain address off loopback is sent', async () => {
    config.load({ sources: [testTool.source({ DEPLOY_ENV: 'production' })] });
    provider.$testClear('http-client');
    const fake = FakeHttpClientProvider.create().client({ timeoutMs: 1000 }).attach();
    fake.replies = [FakeHttpClientProvider.reply(200, { result: [{ n: 1 }] })];
    const db = GraphdbArcade.create()
      .configure({
        url: 'http://graph.internal:2480',
        database: 'kg',
        insecure: { reason: 'mTLS by the mesh' },
      })
      .attach();
    await db.connect();
    assert.equal(fake.sent[0]?.url, 'http://graph.internal:2480/api/v1/query/kg');
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'arcade', name: 'main', reason: 'mTLS by the mesh' },
      { kind: 'http', name: 'graphdb-arcade.main', reason: 'mTLS by the mesh' },
    ]);
    await db.close();
  });
});

/** Starts a JSON answer and breaks the connection while its body is sent. */
function breakBody(response: ServerResponse): void {
  response.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' });
  response.write('{"result":');
  setImmediate(() => response.destroy());
}
