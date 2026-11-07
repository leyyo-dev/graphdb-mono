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
import { ArangoDatabase, type Database } from '@leyyo/graphdb-arango';

// Runs against a real server when ARANGO_URL is set (http://user:password@host:port/database);
// skipped otherwise.
const url = process.env['ARANGO_URL'];

/** The options of `.graph(...)` from a connection URL. */
function optionsOf(value: string): GraphOptions {
  const parsed = new URL(value);
  const database = parsed.pathname.slice(1);
  return {
    url: `${parsed.protocol}//${parsed.host}`,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    ...(database === '' ? {} : { database }),
  };
}

describe.skipIf(url === undefined)('[2] ArangoDB server', () => {
  graphSuite(2, {
    attach: (name) =>
      ArangoDatabase.create(name)
        .graph(optionsOf(url ?? ''))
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
      rename: async (db, scope, row) => {
        await db.execute('UPDATE TO_STRING(@id) WITH { name: @name } IN @@c', {
          '@c': scope,
          ...row,
        });
      },
      wrong: 'FOR d IN RETURN d',
      hasConstraints: true,
    },
  });
});

describe('[3.1] error mapping', () => {
  afterEach(() => {
    graphs.$testReset();
  });

  /** An error as arangojs gives it for an answer of the server. */
  const arangoError = (errorNum: number, code = 400): Error =>
    Object.assign(new Error('failed'), { isArangoError: true, errorNum, code });

  it('[3.1.1] maps the error numbers of ArangoDB', () => {
    const db = ArangoDatabase.create().graph({ url: 'http://localhost:8529' }).attach();
    const cases: [number, unknown][] = [
      [1210, GraphConstraintError],
      [1200, GraphConflictError],
      [29, GraphConflictError],
      [11, GraphAuthenticationError],
      [1501, GraphQueryError],
      [1203, GraphQueryError],
      [1500, GraphUnavailableError],
      [4, GraphDatabaseError],
    ];
    for (const [errorNum, cls] of cases) {
      expect(db.mapError(arangoError(errorNum)), String(errorNum)).toBeInstanceOf(cls);
    }
    expect(db.mapError(arangoError(0, 401))).toBeInstanceOf(GraphAuthenticationError);
  });

  it('[3.1.2] a server that cannot be reached stops connect', async () => {
    const db = ArangoDatabase.create().graph({ url: 'http://127.0.0.1:1' }).attach();
    await expect(db.connect()).rejects.toThrow(GraphUnavailableError);
    expect(db.isConnected).toBe(false);
  });
});
