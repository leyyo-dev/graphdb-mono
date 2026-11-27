import {
  GraphConflictError,
  GraphConstraintError,
  GraphQueryError,
  GraphTimeoutError,
  type GraphErrorClass,
} from '@leyyo/graphdb';
import { GraphdbNeo4j, GraphdbNeo4jSetup } from '@leyyo/graphdb-neo4j';
import type { neo4j } from '@leyyo/graphdb-neo4j/sdk';
import { GraphdbMemgraphConfig } from './config/memgraph.config.ts';

/** The driver of neo4j-driver, the `native` of the connection. */
type Driver = ReturnType<typeof neo4j.driver>;

/** Messages of Memgraph, which gives most of its errors one code. */
const MESSAGES: readonly (readonly [RegExp, GraphErrorClass])[] = [
  [/constraint violation|already exists/i, GraphConstraintError],
  [/conflicting transactions|serialization error/i, GraphConflictError],
  [/timeout|timed out/i, GraphTimeoutError],
];

/**
 * A Memgraph database through neo4j-driver, on Bolt:
 * `GraphdbMemgraph.create().configure(GRAPHDB_MEMGRAPH_CONFIG).attach()` reads `GRAPHDB_MEMGRAPH_*`,
 * `.configure({ url: 'bolt://db:7687' })` takes the options. Queries are Cypher
 * with `$name` parameters, like Neo4j; `.native(...)` takes the config of neo4j-driver.
 */
export class GraphdbMemgraph extends GraphdbNeo4j {
  /** The setup of a Memgraph database. */
  static override create(name?: string): GraphdbNeo4jSetup<GraphdbMemgraph> {
    return new GraphdbNeo4jSetup<GraphdbMemgraph>(
      name,
      (settings, n, library, hooks) => new GraphdbMemgraph('memgraph', n, settings, library, hooks),
      GraphdbMemgraphConfig,
    );
  }

  /**
   * The unique constraint on the key of the records, in Memgraph's syntax; one that exists already
   * is fine. Under Memgraph's snapshot isolation a second writer of the same record at the same
   * time fails (a serialization error, `false`), as a second taker of a missing key does at commit
   * (the constraint, `false`).
   */
  protected override async prepareRecords(native: Driver): Promise<void> {
    try {
      await this.run(native, 'CREATE CONSTRAINT ON (r:LeyyoRecord) ASSERT r.key IS UNIQUE');
    } catch (e) {
      if (!(e instanceof Error && /already exists/i.test(e.message))) {
        throw e;
      }
    }
  }

  protected override errorClassOf(e: unknown): GraphErrorClass | undefined {
    const code = this.codeOf(e);
    if (code?.startsWith('Memgraph.') === true && e instanceof Error) {
      const found = MESSAGES.find(([pattern]) => pattern.test(e.message))?.[1];
      if (found !== undefined) {
        return found;
      }
      return code.startsWith('Memgraph.ClientError.') ? GraphQueryError : undefined;
    }
    return super.errorClassOf(e);
  }
}
