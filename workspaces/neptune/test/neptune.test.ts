import type { ServerResponse } from 'node:http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { asl, config, DeveloperError, envSource, provider, timeLimits } from '@leyyo/core';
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
import { GRAPHDB_NEPTUNE_CONFIG, GraphdbNeptune } from '@leyyo/graphdb-neptune';
import type { TestHttpServer } from '@leyyo/test';
import { vitestKit } from '@leyyo/test/vitest';
import { HttpClientNetworkError, HttpClientTimeoutError, httpClientMetrics } from '@leyyo/http';
import { FetchProvider } from '@leyyo/http-fetch';
import { awsSigV4Signer } from '@leyyo/http-signers';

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

describe.skipIf(url === undefined)('Neptune cluster', () => {
  vitestKit.useRealRun({
    package: '@leyyo/graphdb-neptune',
    target: 'Amazon Neptune',
    kind: 'account',
  });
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
      streamAll: (db, scope) =>
        db.stream<GraphSuiteRow>(
          `MATCH (n:${scope}) RETURN n.id AS id, n.name AS name ORDER BY n.id`,
        ),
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

describe('against a fake server', () => {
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

  test('[graphdb-t201] shutdown cancels the Neptune opening probe while its HTTP body is pending', async () => {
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
    const db = GraphdbNeptune.create('stalled-open')
      .configure({ url: endpoint.url, queryTimeoutMs: 0 })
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

  test('[graphdb-t202] a late Neptune IAM signature does not send an abandoned opening probe', async () => {
    const started = Promise.withResolvers<undefined>();
    const gate = Promise.withResolvers<{ accessKeyId: string; secretAccessKey: string }>();
    const db = GraphdbNeptune.create('late-signature')
      .configure({
        url: fake.url,
        queryTimeoutMs: 0,
        isIam: true,
        region: 'eu-west-1',
        credentials: () => {
          started.resolve(undefined);
          return gate.promise;
        },
      })
      .attach();
    // The driver's own open settles once the late signature is in and the probe was decided.
    const open = vi.spyOn(db as unknown as { open(): Promise<unknown> }, 'open');
    const connecting = db.connect().catch((e: unknown) => e);
    try {
      await started.promise;
      await db.close(80);
      assert.ok((await connecting) instanceof GraphUnavailableError);
      gate.resolve({ accessKeyId: 'AKIDTEST', secretAccessKey: 'secret' });
      const opening = open.mock.results[0]?.value as Promise<unknown>;
      await opening.then(
        () => assert.fail('the abandoned open must not succeed'),
        () => undefined,
      );
      assert.equal(fake.requests.length, 0);
    } finally {
      gate.resolve({ accessKeyId: 'AKIDTEST', secretAccessKey: 'secret' });
    }
  });

  const credentials = () =>
    Promise.resolve({ accessKeyId: 'AKIDTEST', secretAccessKey: 'secret', sessionToken: 'token' });

  test('[graphdb-t140] sends the query and its parameters as a form, unsigned without IAM', async () => {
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

  test('[graphdb-t141] signs every request with SigV4 for neptune-db when IAM is on', async () => {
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

  test('[graphdb-t142] maps the codes of Neptune and the statuses', async () => {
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

  test('[graphdb-t214] the requests go through an HttpClient of @leyyo/http named after the connection, as a third party', async () => {
    const counted = vi.spyOn(httpClientMetrics, 'requested');
    try {
      const db = GraphdbNeptune.create('kg')
        .configure({ url: fake.url, isIam: true, region: 'eu-west-1', credentials })
        .attach();
      await db.connect();
      await asl.$test({ correlationId: 'c-214' }, () => db.execute('RETURN 1'));
      testMatch.same(
        counted.mock.calls.map(([remote, method, status]) => [remote, method, status]),
        [
          ['graphdb-neptune.kg', 'POST', '200'],
          ['graphdb-neptune.kg', 'POST', '200'],
        ],
      );
      // A database gets none of the call's context; the signer of the client signs every request.
      assert.equal(fake.requests[1]?.headers['correlation-id'], undefined);
      assert.match(String(fake.requests[1]?.headers.authorization), /^AWS4-HMAC-SHA256 /);
      await db.close();
    } finally {
      counted.mockRestore();
    }
  });

  test('[graphdb-t143] a cluster that cannot be reached stops connect', async () => {
    const db = GraphdbNeptune.create().configure({ url: 'http://127.0.0.1:1' }).attach();
    const error = await testTool.rejectionOf(db.connect());
    assert.ok(error instanceof GraphUnavailableError);
    testMatch.like(error.params, { op: 'connect' });
  });

  test('[graphdb-t144] IAM without a region stops the attach', () => {
    assert.throws(
      () => GraphdbNeptune.create().configure({ url: fake.url, isIam: true }).attach(),
      DeveloperError,
    );
  });

  test('[graphdb-t145] a time limit and a 408 / 504 fail the call as GraphTimeoutError', async () => {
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

  test('[graphdb-t146] a body that breaks while it is read is mapped to GraphUnavailableError', async () => {
    const db = GraphdbNeptune.create().configure({ url: fake.url }).attach();
    await db.connect();
    reply = { status: 0, body: undefined };
    const error = await testTool.rejectionOf(db.execute('RETURN 1'));
    assert.ok(error instanceof GraphUnavailableError);
    testMatch.like(error.params, { op: 'execute' });
  });

  test('[graphdb-t147] throttling and a 429 fail the call as GraphQuotaError (429, 2026-11-15)', async () => {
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
  test('[graphdb-t148] without an http-client provider, connect fails with a DeveloperError and its fix', async () => {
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

  test('[graphdb-t149] a timeout of the http-client provider is GraphTimeoutError, a network failure unavailable', () => {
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

  test('[graphdb-t150] an ok answer that is no JSON object fails as GraphDatabaseError, never as no rows', async () => {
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

  test('[graphdb-t151] integers beyond 2^53 come as exact decimal strings, safe numbers stay numbers', async () => {
    const db = GraphdbNeptune.create().configure({ url: fake.url }).attach();
    await db.connect();
    reply = { status: 200, body: '{"results":[{"big":9007199254740993,"n":7}]}' };
    testMatch.same(await db.execute('RETURN 1'), { rows: [{ big: '9007199254740993', n: 7 }] });
    await db.close();
  });

  test('[graphdb-t152] the signature is the one awsSigV4Signer of @leyyo/http-signers makes for the request', async () => {
    const db = GraphdbNeptune.create()
      .configure({ url: fake.url, isIam: true, region: 'eu-west-1', credentials })
      .attach();
    await db.connect();
    const sent = fake.requests.at(-1);
    assert.ok(sent !== undefined);
    const url = new URL(`${fake.url}/openCypher`);
    const time = String(sent.headers['x-amz-date']);
    const at = Date.UTC(
      Number(time.slice(0, 4)),
      Number(time.slice(4, 6)) - 1,
      Number(time.slice(6, 8)),
      Number(time.slice(9, 11)),
      Number(time.slice(11, 13)),
      Number(time.slice(13, 15)),
    );
    const expected = await awsSigV4Signer({
      ...(await credentials()),
      region: 'eu-west-1',
      service: 'neptune-db',
      now: () => at,
    })({
      method: 'POST',
      url: url.href,
      // The headers as HttpClient sent them; it adds `accept`, and `host` comes from the URL.
      headers: {
        accept: String(sent.headers.accept),
        'content-type': 'application/x-www-form-urlencoded',
        host: url.host,
      },
      body: new TextEncoder().encode(sent.text),
      isStreamBody: false,
    });
    assert.equal(sent.headers.authorization, expected['Authorization']);
    await db.close();
  });

  test('[graphdb-t153] with IAM and no provider, the credential options of @leyyo/cloud-aws sign', async () => {
    const db = GraphdbNeptune.create()
      .configure({
        url: fake.url,
        isIam: true,
        region: 'eu-west-1',
        accessKeyId: 'AKIDOWN',
        secretAccessKey: 'secret',
      })
      .attach();
    await db.connect();
    const sent = fake.requests.at(-1);
    assert.match(sent?.headers.authorization ?? '', /^AWS4-HMAC-SHA256 Credential=AKIDOWN\//);
    assert.equal(sent?.headers['x-amz-security-token'], undefined);
    await db.close();
  });

  test('[graphdb-t191] the credentials are read again for every request, so a refreshed key signs the next one', async () => {
    let reads = 0;
    const refreshing = () => {
      reads++;
      return Promise.resolve({ accessKeyId: `AKID${String(reads)}`, secretAccessKey: 'secret' });
    };
    const db = GraphdbNeptune.create()
      .configure({ url: fake.url, isIam: true, region: 'eu-west-1', credentials: refreshing })
      .attach();
    await db.connect();
    const readsBefore = reads;
    const sentBefore = fake.requests.length;
    await db.execute('RETURN 1');
    await db.execute('RETURN 2');
    assert.equal(fake.requests.length - sentBefore, 2);
    assert.equal(reads - readsBefore, 2);
    assert.match(
      fake.requests.at(-1)?.headers.authorization ?? '',
      new RegExp(`Credential=AKID${String(reads)}/`),
    );
    await db.close();
  });

  test('[graphdb-t154] credential options that do not fit together fail at connect, before Neptune', async () => {
    const db = GraphdbNeptune.create('partial')
      .configure({ url: fake.url, isIam: true, region: 'eu-west-1', accessKeyId: 'AKIDOWN' })
      .attach();
    const error = await testTool.rejectionOf(db.connect());
    assert.equal((error as DeveloperError).code, 'leyyo.cloud.aws.partial-credentials');
    assert.equal(fake.requests.length, 0);
  });
});

describe('config', () => {
  afterEach(() => {
    graphs.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[graphdb-t155] AWS_REGION is the alias of GRAPHDB_NEPTUNE_REGION', () => {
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

  test('[graphdb-t156] the credential fields of @leyyo/cloud-aws are read under GRAPHDB_NEPTUNE_*', () => {
    vi.stubEnv('GRAPHDB_NEPTUNE_URL', 'https://neptune:8182');
    vi.stubEnv('GRAPHDB_NEPTUNE_IS_IAM', 'true');
    vi.stubEnv('GRAPHDB_NEPTUNE_REGION', 'eu-central-1');
    vi.stubEnv('GRAPHDB_NEPTUNE_WEB_IDENTITY_TOKEN_FILE', '/var/run/token');
    vi.stubEnv('GRAPHDB_NEPTUNE_ROLE_ARN', 'arn:aws:iam::1:role/graph');
    vi.stubEnv('GRAPHDB_NEPTUNE_ROLE_SESSION_NAME', 'graph');
    const db = GraphdbNeptune.create().configure(GRAPHDB_NEPTUNE_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(db.$leyyo.options(), {
      region: 'eu-central-1',
      webIdentityTokenFile: '/var/run/token',
      roleArn: 'arn:aws:iam::1:role/graph',
      roleSessionName: 'graph',
    });
  });
});

describe('records against a fake server', () => {
  // Not run against a real Neptune: the fake answers the record queries as Neptune would, one
  // request at a time, and with ConcurrentModificationException when `conflicts` asks for it.
  let fake: TestHttpServer;
  const records = new Map<string, string>();
  /** How many of the next writing requests fail as a concurrent change of Neptune. */
  let conflicts = 0;

  beforeEach(async () => {
    records.clear();
    conflicts = 0;
    fake = await vitestKit.httpServer((request) =>
      fakeNeptune(request.text, records, () => {
        if (conflicts === 0) {
          return false;
        }
        conflicts--;
        return true;
      }),
    );
  });

  afterEach(() => {
    graphs.$testReset();
  });

  const attach = async () => {
    const db = GraphdbNeptune.create().configure({ url: fake.url }).attach();
    await db.connect();
    return db;
  };

  test('[graphdb-t157] a missing record is written once; a second taker is refused', async () => {
    const db = await attach();
    assert.equal(await db.getRecord('lease-1'), undefined);
    assert.equal(await db.setRecordIf('lease-1', undefined, 'pod-a'), true);
    assert.equal(await db.setRecordIf('lease-1', undefined, 'pod-b'), false);
    assert.equal(await db.getRecord('lease-1'), 'pod-a');
    assert.equal(await db.setRecordIf('lease-1', 'pod-a', undefined), true);
    assert.equal(records.size, 0);
  });

  test('[graphdb-t158] a record is written from the value read; a stale value is refused', async () => {
    const db = await attach();
    await db.setRecordIf('lease-2', undefined, 'pod-a|100');
    assert.equal(await db.setRecordIf('lease-2', 'pod-a|100', 'pod-b|200'), true);
    assert.equal(await db.setRecordIf('lease-2', 'pod-a|100', 'pod-c|300'), false);
    assert.equal(await db.getRecord('lease-2'), 'pod-b|200');
  });

  test('[graphdb-t159] a record is removed only while it holds the value', async () => {
    const db = await attach();
    await db.setRecordIf('lease-3', undefined, 'pod-a');
    assert.equal(await db.setRecordIf('lease-3', 'pod-b', undefined), false);
    assert.equal(await db.setRecordIf('lease-3', 'pod-a', undefined), true);
    assert.equal(await db.getRecord('lease-3'), undefined);
    assert.equal(await db.setRecordIf('lease-3', 'pod-a', undefined), false);
  });

  test('[graphdb-t160] of many takers at once, one wins', async () => {
    const db = await attach();
    const won = await Promise.all(
      ['pod-a', 'pod-b', 'pod-c', 'pod-d'].map((pod) => db.setRecordIf('lease-4', undefined, pod)),
    );
    assert.equal(won.filter((w) => w).length, 1);
  });

  test('[graphdb-t161] a ConcurrentModificationException is false, not an error', async () => {
    const db = await attach();
    await db.setRecordIf('lease-5', undefined, 'pod-a');
    conflicts = 1;
    assert.equal(await db.setRecordIf('lease-5', 'pod-a', 'pod-b'), false);
    assert.equal(await db.getRecord('lease-5'), 'pod-a');
  });

  test('[graphdb-t162] each write is one request that checks and writes', async () => {
    const db = await attach();
    const before = fake.requests.length;
    await db.setRecordIf('lease-6', undefined, 'pod-a');
    await db.setRecordIf('lease-6', 'pod-a', 'pod-b');
    await db.setRecordIf('lease-6', 'pod-b', undefined);
    assert.equal(fake.requests.length - before, 3);
    const parameters = fake.requests
      .slice(before)
      .map((r) => JSON.parse(new URLSearchParams(r.text).get('parameters') ?? '{}') as unknown);
    testMatch.same(parameters, [
      { key: 'lease-6', next: 'pod-a' },
      { key: 'lease-6', expected: 'pod-a', next: 'pod-b' },
      { key: 'lease-6', expected: 'pod-b' },
    ]);
  });
});

/** Starts a JSON answer and breaks the connection while its body is sent. */
function breakBody(response: ServerResponse): void {
  response.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' });
  response.write('{"results":');
  setImmediate(() => response.destroy());
}

/** The parameters of a record query. */
interface RecordParams {
  readonly key: string;
  readonly expected?: string;
  readonly next?: string;
}

/**
 * Answers a request of the fake Neptune: `RETURN 1` and the record queries of `GraphdbNeptune`, on
 * `records`, as Neptune would; a write fails as a concurrent change when `isConflict` says so.
 */
function fakeNeptune(
  body: string,
  records: Map<string, string>,
  isConflict: () => boolean,
): { status: number; body: unknown } {
  const form = new URLSearchParams(body);
  const query = form.get('query') ?? '';
  const { key, expected, next } = JSON.parse(form.get('parameters') ?? '{}') as RecordParams;
  const written = (isWritten: boolean) => ({
    status: 200,
    body: { results: [{ written: isWritten ? 1 : 0 }] },
  });
  if (/^MATCH \(r:LeyyoRecord \{key: \$key\}\) RETURN r\.value AS value$/.test(query)) {
    const value = records.get(key);
    return { status: 200, body: { results: value === undefined ? [] : [{ value }] } };
  }
  if (!query.includes('LeyyoRecord')) {
    return { status: 200, body: { results: [{ 1: 1 }] } };
  }
  if (isConflict()) {
    return {
      status: 500,
      body: { code: 'ConcurrentModificationException', detailedMessage: 'Operation failed' },
    };
  }
  if (/^OPTIONAL MATCH .* WHERE e IS NULL CREATE /.test(query)) {
    if (records.has(key) || next === undefined) {
      return written(false);
    }
    records.set(key, next);
    return written(true);
  }
  const isHeld = records.get(key) === expected;
  if (query.includes(' WHERE r.value = $expected SET r.value = $next ')) {
    if (isHeld && next !== undefined) {
      records.set(key, next);
    }
    return written(isHeld);
  }
  if (query.includes(' WHERE r.value = $expected DELETE r ')) {
    if (isHeld) {
      records.delete(key);
    }
    return written(isHeld);
  }
  return { status: 400, body: { code: 'MalformedQueryException', detailedMessage: query } };
}
