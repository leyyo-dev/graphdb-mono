import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { DeveloperError } from '@leyyo/core';
import {
  GraphConstraintError,
  GraphQueryError,
  GraphUnavailableError,
  type GraphdbBase,
  type GraphExecutor,
  type GraphTransactionOptions,
} from '@leyyo/graphdb';

/** A record of the suite: a numeric id and a name. */
export interface GraphSuiteRow {
  /** The id, unique where the database has constraints. */
  readonly id: number;
  /** The name. */
  readonly name: string;
}

/**
 * How the suite works on the database, in its own language. Every record of a run belongs to
 * `scope`, a name of letters and digits the suite gives (a label, a collection, a predicate
 * prefix), so a shared server is fine.
 */
export interface GraphSuiteDialect {
  /** Prepares the scope: a collection, a unique constraint on `id`, a schema. */
  readonly prepare?: (db: GraphdbBase, scope: string) => Promise<void>;
  /** Removes every record of the scope and what `prepare` created. */
  readonly cleanup: (db: GraphdbBase, scope: string) => Promise<void>;
  /** Adds a record, its values as parameters of the query. */
  readonly insert: (db: GraphExecutor, scope: string, row: GraphSuiteRow) => Promise<void>;
  /** Every record of the scope, ordered by `id`. */
  readonly selectAll: (db: GraphExecutor, scope: string) => Promise<GraphSuiteRow[]>;
  /** Renames the record of an id. */
  readonly rename: (db: GraphExecutor, scope: string, row: GraphSuiteRow) => Promise<void>;
  /** A query with a syntax error; missing for a database without a query language. */
  readonly wrong?: string;
  /** Whether the database refuses a second record of the same id (a unique constraint). */
  readonly hasConstraints: boolean;
  /**
   * The options of `transaction` for the scope (ArangoDB writes its collection); `false` for a
   * database without transactions, whose `transaction` must refuse with a developer error.
   */
  readonly transaction: ((scope: string) => GraphTransactionOptions) | false;
}

/** What the suite runs on. */
export interface GraphSuiteTarget {
  /** Creates an attached, unopened connection; the name is unique per call. */
  readonly attach: (name: string) => GraphdbBase;
  /** How the suite works on the database. */
  readonly dialect: GraphSuiteDialect;
  /**
   * Tests the target cannot pass, by their id within the file (`'6.1'` for `[2.6.1]`), with the
   * reason; for databases that differ (a Gremlin Server without transactions writes no records).
   * They are skipped.
   */
  readonly gaps?: Readonly<Record<string, string>>;
}

/**
 * The behaviour every graph driver must have: `graphSuite(2, { attach, dialect })`. The suite
 * opens the connection, works in a scope of its own, removes it and closes the connection at the
 * end.
 */
export function graphSuite(file: number, target: GraphSuiteTarget): void {
  const n = String(file);
  const suffix = `${String(process.pid)}-${String(Date.now())}`;
  const scope = `LeyyoSuite${suffix.replace('-', 'x')}`;
  const { dialect } = target;
  let db: GraphdbBase;

  beforeAll(async () => {
    // The file number keeps two suites of one file apart when they start in the same millisecond.
    db = target.attach(`suite-${n}-${suffix}`);
    await db.connect();
    await dialect.prepare?.(db, scope);
  });

  afterAll(async () => {
    if (db.isConnected) {
      await dialect.cleanup(db, scope);
      await db.close();
    }
  });

  describe(`[${n}.1] execute`, () => {
    test(`[${n}.1.1] adds records`, async () => {
      await dialect.insert(db, scope, { id: 1, name: 'one' });
      await dialect.insert(db, scope, { id: 2, name: 'two' });
      testMatch.same(await dialect.selectAll(db, scope), [
        { id: 1, name: 'one' },
        { id: 2, name: 'two' },
      ]);
    });

    test(`[${n}.1.2] changes a record`, async () => {
      await dialect.rename(db, scope, { id: 2, name: 'second' });
      testMatch.same(await dialect.selectAll(db, scope), [
        { id: 1, name: 'one' },
        { id: 2, name: 'second' },
      ]);
    });

    test(`[${n}.1.3] answers the ping`, async () => {
      await assert.doesNotReject(db.ping());
    });
  });

  describe(`[${n}.2] errors`, () => {
    test.skipIf(!dialect.hasConstraints)(
      `[${n}.2.1] a second record of the same id is GraphConstraintError`,
      async () => {
        await assert.rejects(
          dialect.insert(db, scope, { id: 1, name: 'again' }),
          GraphConstraintError,
        );
      },
    );

    test.skipIf(dialect.wrong === undefined)(
      `[${n}.2.2] a wrong query is GraphQueryError naming the connection and the operation`,
      async () => {
        const error = await db.execute(dialect.wrong ?? '').then(
          () => undefined,
          (e: unknown) => e,
        );
        assert.ok(error instanceof GraphQueryError);
        testMatch.like(error.params, {
          database: db.name,
          op: 'execute',
        });
      },
    );
  });

  describe(`[${n}.5] transactions`, () => {
    const { transaction } = dialect;

    test.skipIf(transaction === false)(
      `[${n}.5.1] the queries of a transaction are committed together when its work ends`,
      async () => {
        const answer = await db.transaction(
          async (tx) => {
            await dialect.insert(tx, scope, { id: 31, name: 'tx-one' });
            await dialect.insert(tx, scope, { id: 32, name: 'tx-two' });
            return 'done';
          },
          transaction === false ? {} : transaction(scope),
        );
        assert.equal(answer, 'done');
        const ids = (await dialect.selectAll(db, scope)).map((r) => r.id);
        testMatch.same(ids, testMatch.someOf([31, 32]));
      },
    );

    test.skipIf(transaction === false)(
      `[${n}.5.2] a work that throws rolls every query back, and its error comes out`,
      async () => {
        const failure = await db
          .transaction(
            async (tx) => {
              await dialect.insert(tx, scope, { id: 41, name: 'tx-lost' });
              throw new GraphQueryError({ reason: 'the work of the suite fails' });
            },
            transaction === false ? {} : transaction(scope),
          )
          .then(
            () => undefined,
            (e: unknown) => e,
          );
        assert.ok(failure instanceof GraphQueryError);
        const ids = (await dialect.selectAll(db, scope)).map((r) => r.id);
        assert.ok(!ids.includes(41));
      },
    );

    test.skipIf(transaction !== false)(
      `[${n}.5.3] a database without transactions refuses one with a developer error`,
      async () => {
        await assert.rejects(
          db.transaction(() => Promise.resolve(1)),
          testMatch.error({ code: 'leyyo.graphdb.no-transactions' }),
        );
      },
    );
  });

  describe(`[${n}.3] connection`, () => {
    test(`[${n}.3.1] gives the native client while open`, () => {
      assert.equal(db.isConnected, true);
      assert.notEqual(db.native, undefined);
    });

    test(`[${n}.3.2] a closed connection runs nothing and has no native client`, async () => {
      const other = target.attach(`suite-${n}-${suffix}-closed`);
      await other.connect();
      await other.close();
      assert.equal(other.isConnected, false);
      await assert.rejects(other.execute(dialect.wrong ?? 'RETURN 1'), GraphUnavailableError);
      await assert.rejects(other.ping(), GraphUnavailableError);
      assert.throws(() => other.native, DeveloperError);
    });
  });

  describe(`[${n}.6] records`, () => {
    // The lease of a migration run of Velo's catalog graph, under a key of this run only.
    const key = (name: string): string => `suite:${suffix}:${name}`;
    /** `test`, skipped for a gap of the target. */
    const at =
      (id: string) =>
      (title: string, body: () => Promise<void>): void => {
        (target.gaps?.[id] === undefined ? test : test.skip)(title, body);
      };

    at('6.1')(
      `[${n}.6.1] a missing record is written once; a second taker is refused`,
      async () => {
        const lease = key('lease-1');
        assert.equal(await db.getRecord(lease), undefined);
        assert.equal(await db.setRecordIf(lease, undefined, 'pod-a'), true);
        assert.equal(await db.setRecordIf(lease, undefined, 'pod-b'), false);
        assert.equal(await db.getRecord(lease), 'pod-a');
        assert.equal(await db.setRecordIf(lease, 'pod-a', undefined), true);
      },
    );

    at('6.2')(
      `[${n}.6.2] a record is written from the value read; a stale value is refused`,
      async () => {
        const lease = key('lease-2');
        await db.setRecordIf(lease, undefined, 'pod-a|100');
        assert.equal(await db.setRecordIf(lease, 'pod-a|100', 'pod-b|200'), true);
        assert.equal(await db.setRecordIf(lease, 'pod-a|100', 'pod-c|300'), false);
        assert.equal(await db.getRecord(lease), 'pod-b|200');
        assert.equal(await db.setRecordIf(lease, 'pod-b|200', undefined), true);
      },
    );

    at('6.3')(`[${n}.6.3] a record is removed only while it holds the value`, async () => {
      const lease = key('lease-3');
      await db.setRecordIf(lease, undefined, 'pod-a');
      assert.equal(await db.setRecordIf(lease, 'pod-b', undefined), false);
      assert.equal(await db.getRecord(lease), 'pod-a');
      assert.equal(await db.setRecordIf(lease, 'pod-a', undefined), true);
      assert.equal(await db.getRecord(lease), undefined);
      assert.equal(await db.setRecordIf(lease, 'pod-a', undefined), false);
    });

    at('6.4')(`[${n}.6.4] of many takers at once, one wins`, async () => {
      const lease = key('lease-4');
      const won = await Promise.all(
        ['pod-a', 'pod-b', 'pod-c', 'pod-d'].map((pod) => db.setRecordIf(lease, undefined, pod)),
      );
      assert.equal(won.filter((w) => w).length, 1);
      const holder = await db.getRecord(lease);
      assert.ok(holder !== undefined);
      await db.setRecordIf(lease, holder, undefined);
    });

    at('6.5')(`[${n}.6.5] a key that is no plain text is a developer error`, async () => {
      await assert.rejects(
        db.getRecord('lease 1'),
        (e: unknown) =>
          e instanceof DeveloperError && e.code === 'leyyo.graphdb.invalid-record-key',
      );
    });
  });
}
