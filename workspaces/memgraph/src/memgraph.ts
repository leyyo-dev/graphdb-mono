import {
  GraphConflictError,
  GraphConstraintError,
  GraphQueryError,
  GraphUnavailableError,
  type GraphErrorClass,
} from '@leyyo/graphdb';
import { GraphdbNeo4j, GraphdbNeo4jSetup } from '@leyyo/graphdb-neo4j';
import { GraphdbMemgraphConfig } from './config/memgraph.config.ts';

/** Messages of Memgraph, which gives most of its errors one code. */
const MESSAGES: readonly (readonly [RegExp, GraphErrorClass])[] = [
  [/constraint violation|already exists/i, GraphConstraintError],
  [/conflicting transactions|serialization error/i, GraphConflictError],
  [/timeout|timed out/i, GraphUnavailableError],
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
