import { builtin, registry } from '@leyyo/core';
import type { GraphDatabase } from './database.ts';
import { graphs, type GraphDatabaseClass } from './pool.ts';

/** What `@InjectGraph` was given. */
interface InjectGraphOptions {
  readonly cls?: GraphDatabaseClass<GraphDatabase>;
  readonly name?: string;
}

const injectGraphDef = builtin('leyyo.graphdb.InjectGraph', () =>
  registry.define<InjectGraphOptions>({
    fqn: 'leyyo.graphdb.InjectGraph',
    targets: ['accessor'],
    category: 'di',
    tags: ['graphdb'],
    replace: ({ cls, name }) => ({
      get: (): GraphDatabase => (cls === undefined ? graphs.get(name) : graphs.get(cls, name)),
    }),
  }),
);

/** The accessor decorator of `@InjectGraph`. */
type GraphAccessorDecorator<T> = <This>(
  target: ClassAccessorDecoratorTarget<This, T>,
  context: ClassAccessorDecoratorContext<This, T>,
) => ClassAccessorDecoratorResult<This, T>;

/**
 * Injects a graph connection of the pool, read on every access, so the order of setup and
 * bootstrap does not matter: `@InjectGraph('social') accessor db!: GraphDatabase`, typed with
 * `@InjectGraph(ArangoDatabase, 'social') accessor arango!: ArangoDatabase`. Without a name it is
 * `default`; a missing connection, or one of another class, throws on access.
 */
export const InjectGraph = injectGraphDef.factory(
  <D extends GraphDatabase = GraphDatabase>(
    clsOrName?: GraphDatabaseClass<D> | string,
    name?: string,
  ): GraphAccessorDecorator<D> => {
    const options: InjectGraphOptions =
      typeof clsOrName === 'string'
        ? { name: clsOrName }
        : clsOrName === undefined
          ? {}
          : { cls: clsOrName, ...(name === undefined ? {} : { name }) };
    return injectGraphDef.decorate(options) as unknown as GraphAccessorDecorator<D>;
  },
);
