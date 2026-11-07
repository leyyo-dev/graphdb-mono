import { afterEach, describe, expect, it } from 'vitest';
import {
  GraphAuthenticationError,
  GraphConflictError,
  GraphConstraintError,
  GraphDatabaseError,
  GraphQueryError,
  GraphUnavailableError,
  graphs,
  type GraphDatabase,
  type GraphOptions,
} from '@leyyo/graphdb';
import { graphSuite, type GraphSuiteRow } from '@leyyo/graphdb/testing';
import { dgraph, DgraphDatabase } from '@leyyo/graphdb-dgraph';

// Runs against a real server when DGRAPH_URL is set (dgraph://host:port, with user:password@ when
// the server has ACLs); skipped otherwise.
const url = process.env['DGRAPH_URL'];

/** The options of `.graph(...)` from a connection URL. */
function optionsOf(value: string): GraphOptions {
  const parsed = new URL(value);
  return {
    url: `${parsed.protocol}//${parsed.host}`,
    ...(parsed.username === ''
      ? {}
      : {
          user: decodeURIComponent(parsed.username),
          password: decodeURIComponent(parsed.password),
        }),
  };
}

/** The client of a connection. */
const clientOf = (db: GraphDatabase) => (db as DgraphDatabase).native;

/** Runs a mutation in a transaction of its own, the errors mapped. */
async function mutate(db: GraphDatabase, query: string, nquads: string): Promise<void> {
  const mutation = new dgraph.Mutation();
  mutation.setSetNquads(nquads);
  const request = new dgraph.Request();
  request.setQuery(query);
  request.setMutationsList([mutation]);
  request.setCommitNow(true);
  try {
    await clientOf(db).newTxn().doRequest(request);
  } catch (e) {
    throw db.mapError(e, 'mutate');
  }
}

describe.skipIf(url === undefined)('[2] Dgraph server', () => {
  graphSuite(2, {
    attach: (name) =>
      DgraphDatabase.create(name)
        .graph(optionsOf(url ?? ''))
        .attach(),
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
      insert: async (db, scope, row) => {
        await mutate(
          db,
          '',
          `_:n <${scope}.id> "${String(row.id)}" .\n_:n <${scope}.name> ${JSON.stringify(row.name)} .`,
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
      rename: async (db, scope, row) => {
        await mutate(
          db,
          `query { n as var(func: eq(${scope}.id, ${String(row.id)})) }`,
          `uid(n) <${scope}.name> ${JSON.stringify(row.name)} .`,
        );
      },
      wrong: '{ q(func: ) { uid }',
      hasConstraints: true,
    },
  });

  describe('[2.4] parameters', () => {
    afterEach(() => {
      graphs.$testReset();
    });

    it('[2.4.1] declared parameters are passed as strings', async () => {
      const db = DgraphDatabase.create('params')
        .graph(optionsOf(url ?? ''))
        .attach();
      await db.connect();
      const { rows } = await db.execute<{ q: { uid: string }[] }>(
        'query q($id: string) { q(func: uid($id)) { uid } }',
        { id: '0x1' },
      );
      expect(rows[0]?.q).toEqual([{ uid: '0x1' }]);
      await db.close();
    });
  });
});

describe('[3.1] error mapping', () => {
  afterEach(() => {
    graphs.$testReset();
  });

  /** An error as gRPC gives it. */
  const grpcError = (code: number, message = 'failed'): Error =>
    Object.assign(new Error(message), { code });
  const { status } = dgraph.grpc;

  it('[3.1.1] maps gRPC statuses and the messages of Dgraph', () => {
    const db = DgraphDatabase.create().graph({ url: 'dgraph://localhost:9080' }).attach();
    const cases: [Error, unknown][] = [
      [grpcError(status.UNAVAILABLE), GraphUnavailableError],
      [grpcError(status.DEADLINE_EXCEEDED), GraphUnavailableError],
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
      expect(db.mapError(error), error.message).toBeInstanceOf(cls);
    }
  });

  it('[3.1.2] a server that cannot be reached stops connect', async () => {
    const db = DgraphDatabase.create().graph({ url: 'dgraph://127.0.0.1:1' }).attach();
    await expect(db.connect()).rejects.toThrow(GraphUnavailableError);
    expect(db.isConnected).toBe(false);
  });
});
