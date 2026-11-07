import {
  GraphConflictError,
  GraphConstraintError,
  GraphQueryError,
  GraphUnavailableError,
  type GraphErrorClass,
} from '@leyyo/graphdb';
import { Neo4jDatabase, Neo4jSetup } from '@leyyo/graphdb-neo4j';

/** Messages of Memgraph, which gives most of its errors one code. */
const MESSAGES: readonly (readonly [RegExp, GraphErrorClass])[] = [
  [/constraint violation|already exists/i, GraphConstraintError],
  [/conflicting transactions|serialization error/i, GraphConflictError],
  [/timeout|timed out/i, GraphUnavailableError],
];

/**
 * A Memgraph database through neo4j-driver, on Bolt:
 * `MemgraphDatabase.create('main').graph({ url: 'bolt://db:7687' }).attach()`. Queries are Cypher
 * with `$name` parameters, like Neo4j; `.neo4j(...)` takes the config of neo4j-driver.
 */
export class MemgraphDatabase extends Neo4jDatabase {
  /** The setup of a Memgraph database. */
  static override create(name?: string): Neo4jSetup<MemgraphDatabase> {
    return new Neo4jSetup<MemgraphDatabase>(
      name,
      (o, n) => new MemgraphDatabase(n, o.graph, o.neo4j, 'memgraph'),
    );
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
