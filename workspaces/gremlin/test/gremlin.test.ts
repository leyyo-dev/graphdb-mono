import { afterEach, describe, expect, it } from 'vitest';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphDatabaseError,
  GraphQueryError,
  GraphUnavailableError,
  graphs,
  type GraphOptions,
} from '@leyyo/graphdb';
import { graphSuite, type GraphSuiteRow } from '@leyyo/graphdb/testing';
import { GremlinDatabase } from '@leyyo/graphdb-gremlin';

// Runs against a real Gremlin Server with TinkerGraph when GREMLIN_URL is set
// (ws://host:port/gremlin, with user:password@ when the server authenticates); skipped otherwise.
const url = process.env['GREMLIN_URL'];

/** The options of `.graph(...)` from a connection URL. */
function optionsOf(value: string): GraphOptions {
  const parsed = new URL(value);
  return {
    url: `${parsed.protocol}//${parsed.host}${parsed.pathname}`,
    ...(parsed.username === ''
      ? {}
      : {
          user: decodeURIComponent(parsed.username),
          password: decodeURIComponent(parsed.password),
        }),
  };
}

/** A vertex id of the scope: TinkerGraph refuses a second vertex of the same id. */
const vertexId = (scope: string, id: number): number =>
  (Number(scope.split('x')[1] ?? '0') % 1_000_000) * 1000 + id;

describe.skipIf(url === undefined)('[2] Gremlin server', () => {
  graphSuite(2, {
    attach: (name) =>
      GremlinDatabase.create(name)
        .graph(optionsOf(url ?? ''))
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
      rename: async (db, scope, row) => {
        await db.execute("g.V().hasLabel(lbl).has('rid', rid).property(single, 'name', nm)", {
          lbl: scope,
          rid: row.id,
          nm: row.name,
        });
      },
      wrong: 'g.V(.count()',
      hasConstraints: true,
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
    const db = GremlinDatabase.create().graph({ url: 'ws://localhost:8182/gremlin' }).attach();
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
      [responseError(598), GraphUnavailableError],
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
    const db = GremlinDatabase.create().graph({ url: 'ws://127.0.0.1:1/gremlin' }).attach();
    await expect(db.connect()).rejects.toThrow(GraphUnavailableError);
    expect(db.isConnected).toBe(false);
  });
});
