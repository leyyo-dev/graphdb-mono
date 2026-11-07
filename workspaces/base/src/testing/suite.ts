import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DeveloperError } from '@leyyo/core';
import {
  GraphConstraintError,
  GraphQueryError,
  GraphUnavailableError,
  type GraphDatabase,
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
  readonly prepare?: (db: GraphDatabase, scope: string) => Promise<void>;
  /** Removes every record of the scope and what `prepare` created. */
  readonly cleanup: (db: GraphDatabase, scope: string) => Promise<void>;
  /** Adds a record, its values as parameters of the query. */
  readonly insert: (db: GraphDatabase, scope: string, row: GraphSuiteRow) => Promise<void>;
  /** Every record of the scope, ordered by `id`. */
  readonly selectAll: (db: GraphDatabase, scope: string) => Promise<GraphSuiteRow[]>;
  /** Renames the record of an id. */
  readonly rename: (db: GraphDatabase, scope: string, row: GraphSuiteRow) => Promise<void>;
  /** A query with a syntax error; missing for a database without a query language. */
  readonly wrong?: string;
  /** Whether the database refuses a second record of the same id (a unique constraint). */
  readonly hasConstraints: boolean;
}

/** What the suite runs on. */
export interface GraphSuiteTarget {
  /** Creates an attached, unopened connection; the name is unique per call. */
  readonly attach: (name: string) => GraphDatabase;
  /** How the suite works on the database. */
  readonly dialect: GraphSuiteDialect;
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
  let db: GraphDatabase;

  beforeAll(async () => {
    db = target.attach(`suite-${suffix}`);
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
    it(`[${n}.1.1] adds records`, async () => {
      await dialect.insert(db, scope, { id: 1, name: 'one' });
      await dialect.insert(db, scope, { id: 2, name: 'two' });
      expect(await dialect.selectAll(db, scope)).toEqual([
        { id: 1, name: 'one' },
        { id: 2, name: 'two' },
      ]);
    });

    it(`[${n}.1.2] changes a record`, async () => {
      await dialect.rename(db, scope, { id: 2, name: 'second' });
      expect(await dialect.selectAll(db, scope)).toEqual([
        { id: 1, name: 'one' },
        { id: 2, name: 'second' },
      ]);
    });

    it(`[${n}.1.3] answers the ping`, async () => {
      await expect(db.ping()).resolves.toBeUndefined();
    });
  });

  describe(`[${n}.2] errors`, () => {
    it.skipIf(!dialect.hasConstraints)(
      `[${n}.2.1] a second record of the same id is GraphConstraintError`,
      async () => {
        await expect(dialect.insert(db, scope, { id: 1, name: 'again' })).rejects.toThrow(
          GraphConstraintError,
        );
      },
    );

    it.skipIf(dialect.wrong === undefined)(
      `[${n}.2.2] a wrong query is GraphQueryError naming the connection and the operation`,
      async () => {
        const error = await db.execute(dialect.wrong ?? '').then(
          () => undefined,
          (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(GraphQueryError);
        expect((error as GraphQueryError).params).toMatchObject({
          database: db.name,
          op: 'execute',
        });
      },
    );
  });

  describe(`[${n}.3] connection`, () => {
    it(`[${n}.3.1] gives the native client while open`, () => {
      expect(db.isConnected).toBe(true);
      expect(db.native).toBeDefined();
    });

    it(`[${n}.3.2] a closed connection runs nothing and has no native client`, async () => {
      const other = target.attach(`suite-${suffix}-closed`);
      await other.connect();
      await other.close();
      expect(other.isConnected).toBe(false);
      await expect(other.execute(dialect.wrong ?? 'RETURN 1')).rejects.toThrow(
        GraphUnavailableError,
      );
      await expect(other.ping()).rejects.toThrow(GraphUnavailableError);
      expect(() => other.native).toThrow(DeveloperError);
    });
  });
}
