import {
  dataSourcePools,
  DeveloperError,
  type DataSourceClass,
  type DataSourcePool,
} from '@leyyo/core';
import type { GraphdbBase } from './base.ts';
import { graphdbHooks, type GraphdbHook } from './hooks.ts';

/**
 * A class of graph connections, abstract ones included. Only its prototype and name are needed, so
 * classes with a protected constructor (every driver) fit too.
 */
export type GraphdbBaseClass<D extends GraphdbBase> = DataSourceClass<D>;

/**
 * The graph connections of the process, by name (the pool of `@leyyo/core`): `get` throws `leyyo.graphdb.not-found`, `leyyo.graphdb.wrong-class`; `hook(...)` takes
 * a `GraphdbHook` or a transport. A read attaches the setups left without `.attach()` first.
 */
export type GraphPool = DataSourcePool<GraphdbBase, GraphdbHook>;

/** The graph connections of the process: `graphs.get('reports')`. */
export const graphs: GraphPool = dataSourcePools.create<GraphdbBase, GraphdbHook>({
  hooks: graphdbHooks,
  resetKey: 'leyyo.graphdb.graphs',
  errors: {
    notFound: (name) =>
      new DeveloperError('leyyo.graphdb.not-found', 'No graph connection of this name', {
        name,
        hint: 'graphs.get(name) and @InjectGraph(name) find only connections whose setup was created with that name; main is the one without a name.',
        fix: `Create the setup with this name, e.g. GraphdbNeo4j.named('${name}').configure({ ... }), or ask for the name a setup was given.`,
      }),
    wrongClass: (name, expected, found) =>
      new DeveloperError(
        'leyyo.graphdb.wrong-class',
        'The graph connection of this name is of another class',
        {
          name,
          expected,
          actual: found.constructor.name,
          hint: `The connection ${name} was created by ${found.constructor.name}; the class asked for types native, so it must be the driver's own class or a base of it.`,
          fix: `Ask with its class, graphs.get(${found.constructor.name}, '${name}') or @InjectGraph(${found.constructor.name}, '${name}'), or with the name alone for a GraphdbBase.`,
        },
      ),
    duplicateName: (database) =>
      new DeveloperError(
        'leyyo.graphdb.duplicate-name',
        'A graph connection of this name is already attached',
        {
          name: database.name,
          hint: 'A name finds one connection (graphs.get(name), @InjectGraph, config keys <PREFIX>_<NAME>_*); two setups of one name would hide each other.',
          fix: "Give each setup its own name: GraphdbNeo4j.named('reports').configure({ ... }); a second setup of main needs a name too.",
        },
      ),
  },
});
