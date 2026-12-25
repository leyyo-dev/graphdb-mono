import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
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
  type GraphExecutor,
} from '@leyyo/graphdb';
import { graphSuite, type GraphSuiteRow } from '@leyyo/graphdb-testing';
import { GRAPHDB_DGRAPH_CONFIG, GraphdbDgraph } from '@leyyo/graphdb-dgraph';
import { dgraph } from '@leyyo/graphdb-dgraph/sdk';
import { dgraphBlocks } from '../src/dgraph-block.ts';
import { dgraphNquads } from '../src/dgraph-nquads.ts';
import { config, ConfigLoadError, envSource } from '@leyyo/core';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a real server when GRAPHDB_DGRAPH_URL is set (dgraph://host:9080, with GRAPHDB_DGRAPH_USER,
// _PASSWORD and _DATABASE as the server needs); skipped otherwise.
const env = testTool.envOf('GRAPHDB_DGRAPH');
const url = env['url'];
const server = { ...env, url: url ?? '' };

/** The client of a connection. */
const clientOf = (db: GraphExecutor) => (db as GraphdbDgraph).native;

describe.skipIf(url === undefined)('Dgraph server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/graphdb-dgraph',
    target: 'Dgraph (dgraph/standalone:latest)',
    kind: 'container',
  });
  graphSuite(2, {
    attach: (name) => GraphdbDgraph.create(name).configure(server).attach(),
    dialect: {
      prepare: async (db, scope) => {
        const op = new dgraph.Operation();
        op.setSchema(`${scope}.id: int @index(int) @unique @upsert .\n${scope}.name: string .`);
        await clientOf(db).alter(op);
      },
      cleanup: async (db, scope) => {
        for (const predicate of [`${scope}.id`, `${scope}.name`]) {
          const op = new dgraph.Operation();
          op.setDropAttr(predicate);
          await clientOf(db).alter(op);
        }
      },
      // A mutation block through execute, so a transaction's executor runs it too.
      insert: async (db, scope, row) => {
        await db.execute(
          `{ set {\n_:n <${scope}.id> "${String(row.id)}" .\n_:n <${scope}.name> ${JSON.stringify(row.name)} .\n} }`,
        );
      },
      selectAll: async (db, scope) => {
        const { rows } = await db.execute<{ q: Record<string, unknown>[] }>(
          `{ q(func: has(${scope}.id), orderasc: ${scope}.id) { ${scope}.id ${scope}.name } }`,
        );
        return (rows[0]?.q ?? []).map((r): GraphSuiteRow => ({
          id: r[`${scope}.id`] as number,
          name: r[`${scope}.name`] as string,
        }));
      },
      // A DQL answer is one row (an object of named blocks): the stream gives that row.
      streamAll: async function* (db, scope) {
        const rows = db.stream<{ q: Record<string, unknown>[] }>(
          `{ q(func: has(${scope}.id), orderasc: ${scope}.id) { ${scope}.id ${scope}.name } }`,
        );
        for await (const row of rows) {
          for (const r of row.q) {
            yield { id: r[`${scope}.id`] as number, name: r[`${scope}.name`] as string };
          }
        }
      },
      rename: async (db, scope, row) => {
        await db.execute(
          `upsert { query { n as var(func: eq(${scope}.id, ${String(row.id)})) } mutation { set { uid(n) <${scope}.name> ${JSON.stringify(row.name)} . } } }`,
        );
      },
      wrong: '{ q(func: ) { uid }',
      hasConstraints: true,
      transaction: () => ({}),
    },
  });

  describe('writes', () => {
    afterEach(() => {
      graphs.$testReset();
    });

    test('[graphdb-t209] execute runs an upsert block: its condition, its parameters, the uids of its new nodes', async () => {
      const db = GraphdbDgraph.create('writes').configure(server).attach();
      await db.connect();
      const scope = `w${String(process.pid)}${String(Date.now())}`;
      const op = new dgraph.Operation();
      op.setSchema(`${scope}.email: string @index(exact) @upsert .`);
      await db.native.alter(op);
      try {
        const take = `upsert {
          query q($email: string) { u as var(func: eq(${scope}.email, $email)) }
          mutation @if(eq(len(u), 0)) { set { _:rider <${scope}.email> "ada@velo.test" . } }
        }`;
        const [first] = (
          await db.execute<{ uids: Record<string, string> }>(take, { email: 'ada@velo.test' })
        ).rows;
        assert.ok(first?.uids['rider']?.startsWith('0x'));
        const [second] = (
          await db.execute<{ uids: Record<string, string> }>(take, { email: 'ada@velo.test' })
        ).rows;
        testMatch.same(second?.uids, {});
        const { rows } = await db.execute<{ q: unknown[] }>(
          `{ q(func: has(${scope}.email)) { uid } }`,
        );
        assert.equal(rows[0]?.q.length, 1);
      } finally {
        const drop = new dgraph.Operation();
        drop.setDropAttr(`${scope}.email`);
        await db.native.alter(drop);
        await db.close();
      }
    });
  });

  describe('parameters of a write', () => {
    const scope = `p${String(process.pid)}${String(Date.now())}`;
    const predicates = ['name', 'role', 'age', 'score', 'active', 'born', 'text'];
    let db: GraphdbDgraph;

    beforeAll(async () => {
      db = GraphdbDgraph.create('bound').configure(server).attach();
      await db.connect();
      const op = new dgraph.Operation();
      op.setSchema(
        `${scope}.name: string @index(exact) @upsert .\n${scope}.role: string @index(exact) .\n${scope}.age: int .\n${scope}.score: float .\n${scope}.active: bool .\n${scope}.born: datetime .\n${scope}.text: string @lang .`,
      );
      await db.native.alter(op);
    });

    afterAll(async () => {
      for (const predicate of predicates) {
        const drop = new dgraph.Operation();
        drop.setDropAttr(`${scope}.${predicate}`);
        await db.native.alter(drop);
      }
      await db.close();
      graphs.$testReset();
    });

    /** The nodes with a predicate, with every predicate of the scope. */
    const nodesOf = async (predicate: string): Promise<Record<string, unknown>[]> => {
      const { rows } = await db.execute<{ q: Record<string, unknown>[] }>(
        `{ q(func: has(${scope}.${predicate})) { ${predicates.map((p) => `${p}: ${scope}.${p}`).join(' ')} } }`,
      );
      return rows[0]?.q ?? [];
    };

    test('[graphdb-t242] a value that ends its literal and writes statements of its own stays a value', async () => {
      const name = `Eve" .\n _:u <${scope}.role> "admin" .\n _:u <${scope}.name> "Eve`;
      const add = `upsert {
        query q($name: string) { u as var(func: eq(${scope}.name, $name)) }
        mutation @if(eq(len(u), 0)) { set { _:u <${scope}.name> $name .\n _:u <${scope}.age> $age . } }
      }`;
      const [first] = (await db.execute<{ uids: object }>(add, { name, age: 7 })).rows;
      const [second] = (await db.execute<{ uids: object }>(add, { name, age: 7 })).rows;
      assert.deepEqual(Object.keys(first?.uids ?? {}), ['u']);
      testMatch.same(second?.uids, {});
      testMatch.same(await nodesOf('name'), [{ name, age: 7 }]);
      testMatch.same(await nodesOf('role'), []);
      // A delete binds them too, and removes that value only.
      await db.execute(
        `upsert { query q($name: string) { u as var(func: eq(${scope}.name, $name)) } mutation { delete { uid(u) <${scope}.name> $name . } } }`,
        { name },
      );
      testMatch.same(await nodesOf('name'), []);
    });

    test('[graphdb-t243] every text, number, boolean and date comes back as it was written', async () => {
      const controls = Array.from({ length: 0x80 }, (_, code) => String.fromCharCode(code)).join(
        '',
      );
      const text = `${controls} \\" \\u0022 \u0085\u2028\u2029 şğı 🚲 } { $age . <x> # @en ^^`;
      const born = new Date('2026-12-24T10:11:12.345Z');
      await db.transaction(async (tx) => {
        await tx.execute(
          `{ set {
            _:n <${scope}.text> $text .
            _:n <${scope}.age> $age .
            _:n <${scope}.score> $score .
            _:n <${scope}.active> $active .
            _:n <${scope}.born> $born .
          } }`,
          { text, age: -42, score: 1.5e-7, active: false, born },
        );
      });
      testMatch.same(
        (await nodesOf('text')).map((n) => ({ ...n, born: new Date(String(n['born'])) })),
        [{ text, age: -42, score: 1.5e-7, active: false, born }],
      );
    });

    test('[graphdb-t244] a value never deletes more than itself, and _STAR_ALL, every value to Dgraph, is refused', async () => {
      await db.execute(`{ set { _:n <${scope}.role> $role . } }`, { role: 'editor' });
      const drop = `upsert { query { u as var(func: eq(${scope}.role, "editor")) } mutation { delete { uid(u) <${scope}.role> $role . } } }`;
      await assert.rejects(db.execute(drop, { role: '_STAR_ALL' }), GraphQueryError);
      for (const role of ['*', '* .', '\\u005fSTAR_ALL', 'other']) {
        await db.execute(drop, { role });
        testMatch.same(await nodesOf('role'), [{ role: 'editor' }], role);
      }
    });
  });

  describe('parameters', () => {
    afterEach(() => {
      graphs.$testReset();
    });

    test('[graphdb-t90] declared parameters are passed as strings', async () => {
      const db = GraphdbDgraph.create('params').configure(server).attach();
      await db.connect();
      const { rows } = await db.execute<{ q: { uid: string }[] }>(
        'query q($id: string) { q(func: uid($id)) { uid } }',
        { id: '0x1' },
      );
      testMatch.same(rows[0]?.q, [{ uid: '0x1' }]);
      await db.close();
    });
  });
});

describe('error mapping', () => {
  afterEach(() => {
    graphs.$testReset();
  });

  /** An error as gRPC gives it. */
  const grpcError = (code: number, message = 'failed'): Error =>
    Object.assign(new Error(message), { code });
  const { status } = dgraph.grpc;

  test('[graphdb-t91] maps gRPC statuses and the messages of Dgraph', () => {
    const db = GraphdbDgraph.create().configure({ url: 'dgraph://localhost:9080' }).attach();
    const cases: [Error, abstract new (...args: never[]) => object][] = [
      [grpcError(status.UNAVAILABLE), GraphUnavailableError],
      [grpcError(status.DEADLINE_EXCEEDED), GraphTimeoutError],
      [grpcError(status.ABORTED), GraphConflictError],
      [grpcError(status.UNAUTHENTICATED), GraphAuthenticationError],
      [
        grpcError(status.UNKNOWN, 'could not insert duplicate value [1] for predicate [x.id]'),
        GraphConstraintError,
      ],
      [grpcError(status.UNKNOWN, 'while lexing { q(func: ) at line 1 column 11'), GraphQueryError],
      [dgraph.ERR_ABORTED, GraphConflictError],
      [new Error('Failed to sign in user: denied'), GraphAuthenticationError],
      [grpcError(status.INTERNAL, 'boom'), GraphDatabaseError],
    ];
    for (const [error, cls] of cases) {
      assert.ok(db.mapError(error) instanceof cls, error.message);
    }
  });

  test('[graphdb-t92] a server that cannot be reached stops connect', async () => {
    const db = GraphdbDgraph.create().configure({ url: 'dgraph://127.0.0.1:1' }).attach();
    await assert.rejects(db.connect(), GraphUnavailableError);
    assert.equal(db.isConnected, false);
  });

  test('[graphdb-t93] a transport error is never read by its message; the messages of Dgraph match precisely', () => {
    const db = GraphdbDgraph.create().configure({ url: 'dgraph://localhost:9080' }).attach();
    const cases: [Error, abstract new (...args: never[]) => object][] = [
      [grpcError(status.INTERNAL, 'Received invalid frame: expected header'), GraphDatabaseError],
      [grpcError(status.UNAVAILABLE, 'invalid response: expected 200'), GraphUnavailableError],
      [grpcError(status.CANCELLED, 'unique stream conflict'), GraphDatabaseError],
      [grpcError(status.RESOURCE_EXHAUSTED, 'too many requests'), GraphQuotaError],
      [grpcError(status.PERMISSION_DENIED, 'unauthorized'), GraphAuthenticationError],
      [grpcError(status.UNKNOWN, 'unexpected EOF'), GraphDatabaseError],
      [
        grpcError(status.UNKNOWN, 'line 1 column 11: Expected Left round brackets. Got: )'),
        GraphQueryError,
      ],
      [grpcError(status.UNKNOWN, 'Invalid use of comma.'), GraphQueryError],
    ];
    for (const [error, cls] of cases) {
      assert.ok(db.mapError(error) instanceof cls, error.message);
    }
  });
});

describe('config', () => {
  afterEach(() => {
    graphs.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
  });

  test('[graphdb-t94] the sslmode of the config is checked against its literal', async () => {
    vi.stubEnv('GRAPHDB_DGRAPH_URL', 'dgraph://db:9080');
    vi.stubEnv('GRAPHDB_DGRAPH_SSLMODE', 'sometimes');
    const db = GraphdbDgraph.create().configure(GRAPHDB_DGRAPH_CONFIG).attach();
    config.load({ sources: [envSource()] });
    await assert.rejects(db.connect(), ConfigLoadError);
  });
});

describe('credentials', () => {
  afterEach(() => {
    graphs.$testReset();
    vi.restoreAllMocks();
  });

  test('[graphdb-t95] the user and the password reach the login decoded, with @ : / %', async () => {
    const stub = dgraph.DgraphClientStub.prototype;
    const login = vi
      .spyOn(stub, 'login')
      .mockImplementation(() => Promise.resolve(undefined as never));
    vi.spyOn(stub, 'checkVersion').mockResolvedValue(new dgraph.Version());
    const db = GraphdbDgraph.create()
      .configure({ url: 'dgraph://127.0.0.1:1', user: 'ad@min:x/y', password: 'p@ss:w/o%rd' })
      .attach();
    await db.connect();
    assert.equal(login.mock.calls.length, 1);
    testMatch.same(login.mock.calls[0]?.slice(0, 2), ['ad@min:x/y', 'p@ss:w/o%rd']);
    await db.close();
  });
});

describe('answers and deadlines', () => {
  afterEach(() => {
    graphs.$testReset();
    vi.restoreAllMocks();
  });

  /** Answers every query of the stub with `json`; gives the call options it got. */
  function answering(json: string): { options: unknown[] } {
    const stub = dgraph.DgraphClientStub.prototype;
    const options: unknown[] = [];
    vi.spyOn(stub, 'checkVersion').mockImplementation((_check, _metadata, given) => {
      options.push(given);
      return Promise.resolve(new dgraph.Version());
    });
    vi.spyOn(stub, 'query').mockImplementation((_request, _metadata, given) => {
      options.push(given);
      const response = new dgraph.Response();
      response.setJson(new TextEncoder().encode(json));
      return Promise.resolve(response);
    });
    return { options };
  }

  test('[graphdb-t96] an integer beyond 2^53 comes back as its digits, never rounded; others stay numbers', async () => {
    answering('{"q":[{"big":9007199254740993,"small":42,"ratio":0.5,"neg":-9007199254740995}]}');
    const db = GraphdbDgraph.create().configure({ url: 'dgraph://127.0.0.1:1' }).attach();
    await db.connect();
    const { rows } = await db.execute<{ q: Record<string, unknown>[] }>(
      '{ q(func: has(x)) { x } }',
    );
    testMatch.same(rows[0]?.q, [
      { big: '9007199254740993', small: 42, ratio: 0.5, neg: '-9007199254740995' },
    ]);
    await db.close();
  });

  test('[graphdb-t97] the open and every query carry the query ceiling as their gRPC deadline', async () => {
    const { options } = answering('{"q":[]}');
    const db = GraphdbDgraph.create()
      .configure({ url: 'dgraph://127.0.0.1:1', queryTimeoutMs: 2000 })
      .attach();
    const startedAt = Date.now();
    await db.connect();
    await db.execute('{ q(func: has(x)) { x } }');
    assert.equal(options.length, 2);
    for (const given of options) {
      const deadline = (given as { deadline?: number } | undefined)?.deadline ?? 0;
      assert.ok(deadline >= startedAt + 2000 && deadline <= Date.now() + 2000, String(deadline));
    }
    await db.close();
  });

  test('[graphdb-t98] an answer that is no JSON fails as GraphDatabaseError, never as an empty row', async () => {
    answering('<html>');
    const db = GraphdbDgraph.create().configure({ url: 'dgraph://127.0.0.1:1' }).attach();
    await db.connect();
    const error = await testTool.rejectionOf(db.execute('{ q(func: has(x)) { x } }'));
    assert.ok(error instanceof GraphDatabaseError);
    assert.ok(!(error instanceof GraphUnavailableError));
    await db.close();
  });
});

describe('DQL writes', () => {
  test('[graphdb-t208] an upsert block and a mutation block are writes; a query and broken text are not', () => {
    testMatch.same(
      dgraphBlocks.writeOf(`upsert {
        query { u as var(func: eq(email, "a}b")) }
        mutation @if(eq(len(u), 0)) { set { _:n <email> "a}b" . } }
        mutation @if(eq(len(u), 1)) { delete { uid(u) <name> * . } set { uid(u) <seen> "1" . } }
      }`),
      {
        query: 'query { u as var(func: eq(email, "a}b")) }',
        mutations: [
          { cond: '@if(eq(len(u), 0))', set: '_:n <email> "a}b" .' },
          { cond: '@if(eq(len(u), 1))', delete: 'uid(u) <name> * .', set: 'uid(u) <seen> "1" .' },
        ],
      },
    );
    testMatch.same(dgraphBlocks.writeOf('{ set { _:n <name> "Ada" . } }'), {
      mutations: [{ set: '_:n <name> "Ada" .' }],
    });
    for (const text of [
      '{ q(func: has(name)) { name } }',
      'query q($id: string) { q(func: uid($id)) { uid } }',
      '{ set { _:n <name> "Ada" . }',
      'upsert { mutation { set { _:n <a> "1" . } } }',
      'upsert { query { u as var(func: has(a)) } mutation @when(x) { set { _:n <a> "1" . } } }',
      '{ set { _:n <a> "1" . } update { } }',
    ]) {
      assert.equal(dgraphBlocks.writeOf(text), undefined, text);
    }
  });

  test('[graphdb-t245] $name of a write is bound where a value stands, never inside a literal, an IRI, a comment or parentheses', () => {
    const text = `_:n <a> $v . # $v
_:n <$v> "$v \\" $v" (since=$v, by="a)$v") .
uid(v) <a> $v^^<xs:date> .
_:n <a> $v@en .
_:n <a> $other .
_:n$v <a> $$v .`;
    testMatch.same(dgraphNquads.bind(text, { $v: 'x"\\\n' }, 'main'), {
      text: `_:n <a> "x\\"\\\\\\u000a" . # $v
_:n <$v> "$v \\" $v" (since=$v, by="a)$v") .
uid(v) <a> "x\\"\\\\\\u000a"^^<xs:date> .
_:n <a> "x\\"\\\\\\u000a"@en .
_:n <a> $other .
_:n$v <a> $"x\\"\\\\\\u000a" .`,
      names: ['v'],
    });
    testMatch.same(
      dgraphNquads.bind(
        '$a $b $c $d $e',
        { a: 1, b: 1.5, c: 10n, d: true, e: new Date(0) },
        'main',
      ),
      {
        text: '"1"^^<xs:int> "1.5"^^<xs:float> "10"^^<xs:int> "true"^^<xs:boolean> "1970-01-01T00:00:00.000Z"^^<xs:dateTime>',
        names: ['a', 'b', 'c', 'd', 'e'],
      },
    );
  });

  test('[graphdb-t246] a value without a literal is refused before anything is sent', () => {
    for (const value of [null, undefined, Number.NaN, {}, [1], new Date(Number.NaN)]) {
      assert.equal(
        testTool.codeOf(() => dgraphNquads.bind('_:n <a> $v .', { v: value }, 'main')),
        'leyyo.graphdb.dgraph.unwritable-value',
      );
    }
    assert.throws(
      () => dgraphNquads.bind('uid(u) <a> $v .', { v: '_STAR_ALL' }, 'main'),
      (e) => e instanceof GraphQueryError,
    );
    // A parameter only the query reads keeps its text form.
    testMatch.same(dgraphNquads.bind('_:n <a> "1" .', { v: null }, 'main').names, []);
  });

  test('[graphdb-t210] a transaction runs its writes uncommitted and commits them together; a failed work discards them', async () => {
    const stub = dgraph.DgraphClientStub.prototype;
    vi.spyOn(stub, 'checkVersion').mockResolvedValue(new dgraph.Version());
    const requests: { commitNow: boolean; mutations: number }[] = [];
    vi.spyOn(stub, 'query').mockImplementation((request) => {
      requests.push({
        commitNow: request.getCommitNow(),
        mutations: request.getMutationsList().length,
      });
      const response = new dgraph.Response();
      response.setJson(new TextEncoder().encode('{}'));
      const context = new dgraph.TxnContext();
      context.setStartTs(7);
      response.setTxn(context);
      return Promise.resolve(response);
    });
    const commit = vi.spyOn(stub, 'commitOrAbort').mockResolvedValue(new dgraph.TxnContext());
    const db = GraphdbDgraph.create().configure({ url: 'dgraph://127.0.0.1:1' }).attach();
    try {
      await db.connect();
      await db.transaction(async (tx) => {
        await tx.execute('{ set { _:a <name> "one" . } }');
        await tx.execute('{ set { _:b <name> "two" . } }');
      });
      testMatch.same(requests, [
        { commitNow: false, mutations: 1 },
        { commitNow: false, mutations: 1 },
      ]);
      assert.equal(commit.mock.calls.length, 1);
      assert.equal(commit.mock.calls[0]?.[0].getAborted(), false);
      await assert.rejects(
        db.transaction(async (tx) => {
          await tx.execute('{ set { _:c <name> "lost" . } }');
          throw new GraphQueryError({ reason: 'the work fails' });
        }),
        GraphQueryError,
      );
      assert.equal(commit.mock.calls[1]?.[0].getAborted(), true);
      await db.execute('{ set { _:d <name> "alone" . } }');
      assert.equal(requests.at(-1)?.commitNow, true);
    } finally {
      await db.close();
      vi.restoreAllMocks();
      graphs.$testReset();
    }
  });
});
