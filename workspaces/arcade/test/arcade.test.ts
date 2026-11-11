import { createServer, type Server } from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DeveloperError, sourceHookTool, type SourceOpened } from '@leyyo/core';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphDatabaseError,
  GraphQueryError,
  GraphUnavailableError,
  graphs,
} from '@leyyo/graphdb';
import { graphServerOf, graphSuite, type GraphSuiteRow } from '@leyyo/graphdb/testing';
import {
  GraphdbArcade,
  type GraphdbArcadeOptions,
  type ArcadeLanguage,
} from '@leyyo/graphdb-arcade';

// Runs against a real server when GRAPHDB_ARCADE_URL is set (http://host:2480, with
// GRAPHDB_ARCADE_DATABASE, _USER and _PASSWORD); skipped otherwise.
const found = graphServerOf('GRAPHDB_ARCADE');
const url = found?.url;
const server: GraphdbArcadeOptions = { ...found, url: url ?? '', database: found?.database ?? '' };

describe.skipIf(url === undefined)('[2] ArcadeDB server', () => {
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
      rename: async (db, scope, row) => {
        await db.execute(`UPDATE ${scope} SET name = :name WHERE id = :id`, { ...row });
      },
      wrong: 'SELEC FROM nothing',
      hasConstraints: true,
      transaction: () => ({}),
    },
  });

  describe('[2.4] languages', () => {
    afterEach(() => {
      graphs.$testReset();
    });

    it('[2.4.1] runs Cypher when the connection says so, and any language through native', async () => {
      const db = GraphdbArcade.create('cypher')
        .configure({ ...server, language: 'cypher' })
        .attach();
      await db.connect();
      expect((await db.execute('RETURN $n AS n', { n: 7 })).rows).toEqual([{ n: 7 }]);
      expect(await db.native.query('SELECT 1 AS one', undefined, { language: 'sql' })).toEqual([
        { one: 1 },
      ]);
      await db.ping();
      await db.close();
    });
  });
});

describe('[3.1] against a fake server', () => {
  let server: Server;
  let base = '';
  const requests: { url: string; authorization: string | undefined; body: unknown }[] = [];
  let reply: { status: number; body: unknown } = { status: 200, body: { result: [] } };

  beforeAll(async () => {
    server = createServer((req, res) => {
      let text = '';
      req.on('data', (chunk: Buffer) => (text += chunk.toString()));
      req.on('end', () => {
        requests.push({
          url: req.url ?? '',
          authorization: req.headers.authorization,
          body: JSON.parse(text) as unknown,
        });
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(reply.body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    base = `http://127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  afterEach(() => {
    graphs.$testReset();
    requests.length = 0;
    reply = { status: 200, body: { result: [] } };
  });

  /** A connection to the fake server, opened. */
  async function opened(language?: ArcadeLanguage): Promise<GraphdbArcade> {
    const db = GraphdbArcade.create()
      .configure({
        url: `${base}/`,
        database: 'kg',
        user: 'root',
        password: 'secret',
        ...(language === undefined ? {} : { language }),
      })
      .attach();
    await db.connect();
    return db;
  }

  it('[3.1.1] sends the command, its language and parameters with basic auth', async () => {
    const db = await opened();
    reply = { status: 200, body: { result: [{ id: 1 }] } };
    expect(await db.execute('SELECT FROM V WHERE id = :id', { id: 1 })).toEqual({
      rows: [{ id: 1 }],
    });
    expect(requests.map((r) => r.url)).toEqual(['/api/v1/query/kg', '/api/v1/command/kg']);
    expect(requests[1]).toEqual({
      url: '/api/v1/command/kg',
      authorization: `Basic ${Buffer.from('root:secret').toString('base64')}`,
      body: { language: 'sql', command: 'SELECT FROM V WHERE id = :id', params: { id: 1 } },
    });
  });

  it('[3.1.2] maps the exceptions of the server and the statuses', async () => {
    const db = await opened('cypher');
    const cases: [unknown, number, unknown][] = [
      ['com.arcadedb.exception.DuplicatedKeyException', 503, GraphConstraintError],
      ['com.arcadedb.exception.ConcurrentModificationException', 500, GraphConflictError],
      ['com.arcadedb.query.sql.parser.ParseException', 400, GraphQueryError],
      ['com.arcadedb.exception.CommandParsingException', 400, GraphQueryError],
      ['com.arcadedb.server.security.ServerSecurityException', 403, GraphAuthenticationError],
      [undefined, 401, GraphAuthenticationError],
      [undefined, 503, GraphUnavailableError],
      ['com.arcadedb.exception.SomethingElse', 500, GraphDatabaseError],
    ];
    for (const [exception, status, cls] of cases) {
      reply = { status, body: { error: 'failed', exception } };
      const error = await db.execute('RETURN 1').then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(error, String(exception)).toBeInstanceOf(cls);
      expect((error as GraphDatabaseError).params).toMatchObject({ op: 'execute' });
    }
    expect((requests.at(-1)?.body as { language: string }).language).toBe('cypher');
  });

  it('[3.1.3] a server that cannot be reached stops connect', async () => {
    const db = GraphdbArcade.create()
      .configure({ url: 'http://127.0.0.1:1', database: 'kg' })
      .attach();
    const error = await db.connect().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(GraphUnavailableError);
    expect((error as GraphUnavailableError).params).toMatchObject({ op: 'connect' });
  });

  it('[3.1.4] an unknown language stops the attach', () => {
    expect(() =>
      GraphdbArcade.create()
        .configure({ url: base, database: 'kg', language: 'sparql' as ArcadeLanguage })
        .attach(),
    ).toThrow(DeveloperError);
  });

  it('[3.1.5] the hook gets the password given in options as a digest, never in clear', async () => {
    const key = { id: 'k1', secret: 'hook-key' };
    const events: SourceOpened[] = [];
    const sent: object[] = [];
    graphs.hook({ opened: (e) => void events.push(e) }, { digestKey: key });
    graphs.hook({
      send: (_channel, data) => {
        sent.push(data);
        return Promise.resolve();
      },
      request: () => Promise.reject(new Error('not used')),
      consume: () => Promise.resolve(() => Promise.resolve()),
    });
    const db = await opened();
    await new Promise((resolve) => setImmediate(resolve));
    expect(events[0]).toMatchObject({
      area: 'graphdb',
      tech: 'arcade',
      name: 'main',
      given: 'options',
      fields: { url: `${base}/`, database: 'kg', user: 'root' },
    });
    expect(events[0]?.fields['password']).toEqual(sourceHookTool.digest('secret', key));
    expect(JSON.stringify(events)).not.toContain('"secret"');
    // A hook without a key leaves the secret out.
    expect(sent[0]).toMatchObject({ omitted: ['password'] });
    expect(JSON.stringify(sent)).not.toContain('"secret"');
    await db.close();
  });
});
