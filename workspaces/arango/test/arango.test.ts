import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testTool } from '@leyyo/core/testing';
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
import { ResponseTimeoutError } from 'arangojs/errors';
import { GraphdbArango, type Database } from '@leyyo/graphdb-arango';

// Runs against a real server when GRAPHDB_ARANGO_URL is set (http://host:8529, with GRAPHDB_ARANGO_USER,
// _PASSWORD and _DATABASE as the server needs); skipped otherwise.
const env = testTool.envOf('GRAPHDB_ARANGO');
const url = env['url'];
const server = { ...env, url: url ?? '' };

describe.skipIf(url === undefined)('[2] ArangoDB server', () => {
  graphSuite(2, {
    attach: (name) => GraphdbArango.create(name).configure(server).attach(),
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
      // ArangoDB declares the collections a transaction writes; the scope is the collection.
      transaction: (scope) => ({ write: [scope] }),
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

  test('[3.1.1] maps the error numbers of ArangoDB', () => {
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

  test('[3.1.2] a server that cannot be reached stops connect', async () => {
    const db = GraphdbArango.create().configure({ url: 'http://127.0.0.1:1' }).attach();
    await assert.rejects(db.connect(), GraphUnavailableError);
    assert.equal(db.isConnected, false);
  });

  test('[3.1.3] a timed-out request, a 403 and a 408 / 504 are not GraphUnavailableError', () => {
    const db = GraphdbArango.create().configure({ url: 'http://localhost:8529' }).attach();
    const timedOut = new ResponseTimeoutError(undefined, new Request('http://localhost:8529'));
    assert.ok(db.mapError(timedOut) instanceof GraphTimeoutError);
    assert.ok(db.mapError(arangoError(0, 403)) instanceof GraphAuthenticationError);
    assert.ok(db.mapError(arangoError(0, 408)) instanceof GraphTimeoutError);
    assert.ok(db.mapError(arangoError(0, 504)) instanceof GraphTimeoutError);
    assert.ok(!(db.mapError(arangoError(0, 403)) instanceof GraphUnavailableError));
  });

  test('[3.1.4] a 429 is GraphQuotaError (2026-11-15), not GraphUnavailableError', () => {
    const db = GraphdbArango.create().configure({ url: 'http://localhost:8529' }).attach();
    assert.ok(db.mapError(arangoError(0, 429)) instanceof GraphQuotaError);
  });
});
