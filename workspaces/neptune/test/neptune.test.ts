import type { ServerResponse } from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, DeveloperError, envSource, provider } from '@leyyo/core';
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
import { GRAPHDB_NEPTUNE_CONFIG, GraphdbNeptune } from '@leyyo/graphdb-neptune';
import type { TestHttpServer } from '@leyyo/test';
import { vitestKit } from '@leyyo/test/vitest';
import { HttpClientNetworkError, HttpClientTimeoutError } from '@leyyo/http';
import { FetchProvider } from '@leyyo/http-fetch';

// The drivers send through the http-client provider the application attaches.
beforeAll(() => {
  FetchProvider.create().attach();
});

afterAll(() => {
  provider.$testClear('http-client');
});

// Runs against a real cluster when GRAPHDB_NEPTUNE_URL is set (https://host:port); with
// GRAPHDB_NEPTUNE_REGION the requests are signed with the credentials of the AWS default chain.
// Skipped otherwise.
const { url, region } = testTool.envOf('GRAPHDB_NEPTUNE');

describe.skipIf(url === undefined)('[2] Neptune cluster', () => {
  graphSuite(2, {
    attach: (name) => {
      return GraphdbNeptune.create(name)
        .configure({ url: url ?? '', ...(region === undefined ? {} : { isIam: true, region }) })
        .attach();
    },
    dialect: {
      cleanup: async (db, scope) => {
        await db.execute(`MATCH (n:${scope}) DETACH DELETE n`);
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
      hasConstraints: false,
      // openCypher over HTTP runs one request at a time, no transaction across them.
      transaction: false,
    },
  });
});

describe('[3.1] against a fake server', () => {
  let fake: TestHttpServer;
  /** The answer to the next requests; status `0` breaks the connection while the body is sent. */
  let reply: { status: number; body: unknown };

  beforeEach(async () => {
    reply = { status: 200, body: { results: [] } };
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

  const credentials = () =>
    Promise.resolve({ accessKeyId: 'AKIDTEST', secretAccessKey: 'secret', sessionToken: 'token' });

  test('[3.1.1] sends the query and its parameters as a form, unsigned without IAM', async () => {
    const db = GraphdbNeptune.create().configure({ url: fake.url }).attach();
    await db.connect();
    reply = { status: 200, body: { results: [{ n: 7 }] } };
    testMatch.same(await db.execute('RETURN $n AS n', { n: 7 }), { rows: [{ n: 7 }] });
    const last = fake.requests.at(-1);
    const form = new URLSearchParams(last?.text);
    assert.equal(last?.path, '/openCypher');
    assert.equal(form.get('query'), 'RETURN $n AS n');
    testMatch.same(JSON.parse(form.get('parameters') ?? ''), { n: 7 });
    assert.equal(last.headers.authorization, undefined);
  });

  test('[3.1.2] signs every request with SigV4 for neptune-db when IAM is on', async () => {
    const db = GraphdbNeptune.create()
      .configure({ url: fake.url, isIam: true, region: 'eu-west-1', credentials })
      .attach();
    await db.connect();
    await db.ping();
    for (const request of fake.requests) {
      assert.match(
        request.headers.authorization ?? '',
        /^AWS4-HMAC-SHA256 Credential=AKIDTEST\/\d{8}\/eu-west-1\/neptune-db\/aws4_request, SignedHeaders=.*host/,
      );
      assert.match(String(request.headers['x-amz-date']), /^\d{8}T\d{6}Z$/);
      assert.equal(request.headers['x-amz-security-token'], 'token');
    }
    assert.equal(fake.requests.length, 2);
  });

  test('[3.1.3] maps the codes of Neptune and the statuses', async () => {
    const db = GraphdbNeptune.create().configure({ url: fake.url }).attach();
    await db.connect();
    const cases: [string | undefined, number, abstract new (...args: never[]) => object][] = [
      ['ConstraintViolationException', 400, GraphConstraintError],
      ['ConcurrentModificationException', 500, GraphConflictError],
      ['MalformedQueryException', 400, GraphQueryError],
      ['AccessDeniedException', 403, GraphAuthenticationError],
      ['TimeLimitExceededException', 500, GraphTimeoutError],
      [undefined, 503, GraphUnavailableError],
      ['InternalFailureException', 500, GraphDatabaseError],
    ];
    for (const [code, status, cls] of cases) {
      reply = { status, body: { code, detailedMessage: 'failed', requestId: 'r-1' } };
      const error = await testTool.rejectionOf(db.execute('RETURN 1'));
      assert.ok(error instanceof cls, String(code));
      testMatch.like((error as GraphDatabaseError).params, { op: 'execute' });
    }
  });

  test('[3.1.4] a cluster that cannot be reached stops connect', async () => {
    const db = GraphdbNeptune.create().configure({ url: 'http://127.0.0.1:1' }).attach();
    const error = await testTool.rejectionOf(db.connect());
    assert.ok(error instanceof GraphUnavailableError);
    testMatch.like(error.params, { op: 'connect' });
  });

  test('[3.1.5] IAM without a region stops the attach', () => {
    assert.throws(
      () => GraphdbNeptune.create().configure({ url: fake.url, isIam: true }).attach(),
      DeveloperError,
    );
  });

  test('[3.1.6] a time limit and a 408 / 504 fail the call as GraphTimeoutError', async () => {
    const db = GraphdbNeptune.create().configure({ url: fake.url }).attach();
    await db.connect();
    const cases: [string | undefined, number][] = [
      ['TimeLimitExceededException', 500],
      [undefined, 408],
      [undefined, 504],
    ];
    for (const [code, status] of cases) {
      reply = { status, body: { code, detailedMessage: 'failed' } };
      const error = await testTool.rejectionOf(db.execute('RETURN 1'));
      assert.ok(error instanceof GraphTimeoutError, `${String(code)} ${String(status)}`);
      assert.ok(!(error instanceof GraphUnavailableError));
    }
  });

  test('[3.1.7] a body that breaks while it is read is mapped to GraphUnavailableError', async () => {
    const db = GraphdbNeptune.create().configure({ url: fake.url }).attach();
    await db.connect();
    reply = { status: 0, body: undefined };
    const error = await testTool.rejectionOf(db.execute('RETURN 1'));
    assert.ok(error instanceof GraphUnavailableError);
    testMatch.like(error.params, { op: 'execute' });
  });

  test('[3.1.8] throttling and a 429 fail the call as GraphQuotaError (429, 2026-11-15)', async () => {
    const db = GraphdbNeptune.create().configure({ url: fake.url }).attach();
    await db.connect();
    const cases: [string | undefined, number][] = [
      ['ThrottlingException', 400],
      ['TooManyRequestsException', 429],
      [undefined, 429],
    ];
    for (const [code, status] of cases) {
      reply = { status, body: { code, detailedMessage: 'failed' } };
      const error = await testTool.rejectionOf(db.execute('RETURN 1'));
      assert.ok(error instanceof GraphQuotaError, `${String(code)} ${String(status)}`);
      assert.ok(!(error instanceof GraphUnavailableError));
    }
  });
  test('[3.1.9] without an http-client provider, connect fails with a DeveloperError and its fix', async () => {
    provider.$testClear('http-client');
    try {
      const db = GraphdbNeptune.create().configure({ url: fake.url }).attach();
      const error = await testTool.rejectionOf(db.connect());
      assert.ok(error instanceof DeveloperError);
      testMatch.like(error.params, { provider: 'HttpClientProvider' });
      assert.match(String(error.params['fix']), /FetchProvider\.create\(\)\.attach\(\)/);
      assert.equal(fake.requests.length, 0);
    } finally {
      FetchProvider.create().attach();
    }
  });

  test('[3.1.10] a timeout of the http-client provider is GraphTimeoutError, a network failure unavailable', () => {
    const db = GraphdbNeptune.create().configure({ url: fake.url }).attach();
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

  test('[3.1.11] an ok answer that is no JSON object fails as GraphDatabaseError, never as no rows', async () => {
    const db = GraphdbNeptune.create().configure({ url: fake.url }).attach();
    await db.connect();
    for (const body of ['<html>proxy</html>', '[1, 2]']) {
      reply = { status: 200, body };
      const error = await testTool.rejectionOf(db.execute('RETURN 1'));
      assert.ok(error instanceof GraphDatabaseError, body);
      assert.ok(!(error instanceof GraphUnavailableError), body);
      testMatch.like(error.params, { op: 'execute' });
    }
    await db.close();
  });

  test('[3.1.12] integers beyond 2^53 come as exact decimal strings, safe numbers stay numbers', async () => {
    const db = GraphdbNeptune.create().configure({ url: fake.url }).attach();
    await db.connect();
    reply = { status: 200, body: '{"results":[{"big":9007199254740993,"n":7}]}' };
    testMatch.same(await db.execute('RETURN 1'), { rows: [{ big: '9007199254740993', n: 7 }] });
    await db.close();
  });
});

describe('[3.2] config', () => {
  afterEach(() => {
    graphs.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[3.2.1] AWS_REGION is the alias of GRAPHDB_NEPTUNE_REGION', () => {
    vi.stubEnv('GRAPHDB_NEPTUNE_REGION', undefined);
    vi.stubEnv('GRAPHDB_NEPTUNE_URL', 'https://neptune:8182');
    vi.stubEnv('GRAPHDB_NEPTUNE_IS_IAM', 'true');
    vi.stubEnv('AWS_REGION', 'eu-west-1');
    const db = GraphdbNeptune.create().configure(GRAPHDB_NEPTUNE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(db.$leyyo.options(), {
      url: 'https://neptune:8182',
      isIam: true,
      region: 'eu-west-1',
    });
  });
});

/** Starts a JSON answer and breaks the connection while its body is sent. */
function breakBody(response: ServerResponse): void {
  response.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' });
  response.write('{"results":');
  setImmediate(() => response.destroy());
}
