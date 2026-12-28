import { builtin, connections, registry } from '@leyyo/core';
import type { GraphdbBase } from './base.ts';
import { graphs, type GraphdbBaseClass } from './pool.ts';
import { FQN } from './leyyo/namespace.ts';

/** What `@InjectGraph` was given. */
interface InjectGraphOptions {
  readonly cls?: GraphdbBaseClass<GraphdbBase>;
  readonly name?: string;
}

const injectGraphDef = builtin(FQN.of('InjectGraph'), () =>
  registry.define<InjectGraphOptions, 'accessor'>({
    fqn: FQN.of('InjectGraph'),
    targets: ['accessor'],
    category: 'di',
    tags: ['graphdb'],
    replace: ({ cls, name }) => ({
      get(this: object): GraphdbBase {
        const database = cls === undefined ? graphs.get(name) : graphs.get(cls, name);
        // The class that injects it uses it (`usedBy` of /infra/ready).
        connections.find('graphdb', database.name)?.use(this.constructor.name);
        return database;
      },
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
 * bootstrap does not matter: `@InjectGraph('social') accessor db!: GraphdbBase`, typed with
 * `@InjectGraph(GraphdbArango, 'social') accessor arango!: GraphdbArango`. Without a name it is
 * `main`; a missing connection, or one of another class, throws on access.
 */
export const InjectGraph = injectGraphDef.factory(
  <D extends GraphdbBase = GraphdbBase>(
    clsOrName?: GraphdbBaseClass<D> | string,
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
