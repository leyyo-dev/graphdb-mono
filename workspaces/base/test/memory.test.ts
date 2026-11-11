import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DeveloperError } from '@leyyo/core';
import {
  GraphConstraintError,
  GraphHost,
  GraphQueryError,
  graphs,
  type GraphExecutor,
} from '@leyyo/graphdb';
import {
  graphSuite,
  GraphdbMemory,
  type MemoryDirection,
  type MemoryGraph,
  type MemoryNode,
} from '@leyyo/graphdb/testing';

/** The graph of a connection. */
const graphOf = (db: GraphExecutor): MemoryGraph => (db as GraphdbMemory).native;

graphSuite(6, {
  attach: (name) => GraphdbMemory.create(name).configure({}).attach(),
  dialect: {
    prepare: (db, scope) => {
      graphOf(db).addUnique(scope, 'id');
      return Promise.resolve();
    },
    cleanup: (db, scope) => {
      for (const node of graphOf(db).findNodes({ label: scope })) {
        graphOf(db).removeNode(node.id);
      }
      return Promise.resolve();
    },
    insert: async (db, scope, row) => {
      graphOf(db).addNode(scope, { ...row });
      await Promise.resolve();
    },
    selectAll: (db, scope) =>
      Promise.resolve(
        graphOf(db)
          .findNodes({ label: scope })
          .map((n) => ({ id: n.properties['id'] as number, name: n.properties['name'] as string }))
          .sort((a, b) => a.id - b.id),
      ),
    rename: (db, scope, row) => {
      const [node] = graphOf(db).findNodes({ label: scope, where: { id: row.id } });
      graphOf(db).updateNode(node?.id ?? '', { name: row.name });
      return Promise.resolve();
    },
    hasConstraints: true,
    // The memory graph runs no query language, so no transaction either.
    transaction: false,
  },
});

/** The names of nodes. */
const names = (nodes: readonly MemoryNode[] | undefined): unknown[] =>
  (nodes ?? []).map((n) => n.properties['name']);

describe('[6.4] memory graph', () => {
  let db: GraphdbMemory;
  let graph: MemoryGraph;

  beforeEach(async () => {
    db = GraphdbMemory.create('social').configure({}).attach();
    await new GraphHost().connect();
    graph = db.native;
  });

  afterEach(() => {
    graphs.$testReset();
  });

  /** Ada -> Bob -> Cem -> Dan, Ada -> Eve, all KNOWS; Bob -> Ada LIKES. */
  function people(): Record<string, string> {
    const ids: Record<string, string> = {};
    for (const name of ['Ada', 'Bob', 'Cem', 'Dan', 'Eve']) {
      ids[name] = graph.addNode(['Person'], { name }).id;
    }
    const id = (name: string): string => ids[name] ?? '';
    graph.addEdge('KNOWS', id('Ada'), id('Bob'), { since: 2020 });
    graph.addEdge('KNOWS', id('Bob'), id('Cem'));
    graph.addEdge('KNOWS', id('Cem'), id('Dan'));
    graph.addEdge('KNOWS', id('Ada'), id('Eve'));
    graph.addEdge('LIKES', id('Bob'), id('Ada'));
    return ids;
  }

  it('[6.4.1] attaches without .configure(...), opens with the host and keeps its graph over a close', async () => {
    expect(db.isConnected).toBe(true);
    graph.addNode('Person', { name: 'Ada' });
    await db.close();
    await db.connect();
    expect(names(db.native.findNodes())).toEqual(['Ada']);
  });

  it('[6.4.2] refuses every query with a developer error', async () => {
    const error = await db.execute('MATCH (n) RETURN n').then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(DeveloperError);
    expect((error as DeveloperError).code).toBe('leyyo.graphdb.memory.no-query');
  });

  it('[6.4.3] finds nodes by label and properties, and gives copies', () => {
    const ada = graph.addNode(['Person', 'Admin'], { name: 'Ada', tags: ['a'] });
    graph.addNode('Person', { name: 'Bob', tags: ['b'] });
    graph.addNode('City', { name: 'Ankara' });
    expect(names(graph.findNodes({ label: 'Person' }))).toEqual(['Ada', 'Bob']);
    expect(names(graph.findNodes({ label: 'Admin' }))).toEqual(['Ada']);
    expect(names(graph.findNodes({ where: { tags: ['b'] } }))).toEqual(['Bob']);
    (ada.properties['tags'] as string[]).push('changed');
    expect(graph.getNode(ada.id).properties).toEqual({ name: 'Ada', tags: ['a'] });
    expect(graph.findNode('n999')).toBeUndefined();
    expect(() => graph.getNode('n999')).toThrow(GraphQueryError);
  });

  it('[6.4.4] updates and removes properties, and removes a node with its edges', () => {
    const ids = people();
    const bob = ids['Bob'] ?? '';
    expect(graph.updateNode(bob, { age: 30, name: undefined }).properties).toEqual({ age: 30 });
    expect(graph.removeNode(bob)).toBe(true);
    expect(graph.removeNode(bob)).toBe(false);
    expect(graph.findEdges().map((e) => e.type)).toEqual(['KNOWS', 'KNOWS']);
  });

  it('[6.4.5] finds and updates edges', () => {
    const ids = people();
    const [knows] = graph.findEdges({ from: ids['Ada'] ?? '', where: { since: 2020 } });
    expect(knows?.to).toBe(ids['Bob']);
    expect(graph.updateEdge(knows?.id ?? '', { since: 2021 }).properties).toEqual({ since: 2021 });
    expect(graph.findEdges({ type: 'LIKES' })).toHaveLength(1);
    expect(graph.removeEdge(knows?.id ?? '')).toBe(true);
    expect(() => graph.addEdge('KNOWS', ids['Ada'] ?? '', 'n999')).toThrow(GraphQueryError);
  });

  it('[6.4.6] gives neighbors by type and direction', () => {
    const ids = people();
    const ada = ids['Ada'] ?? '';
    expect(names(graph.neighbors(ada))).toEqual(['Bob', 'Eve']);
    expect(names(graph.neighbors(ada, { direction: 'in' }))).toEqual(['Bob']);
    expect(names(graph.neighbors(ada, { type: 'KNOWS', direction: 'both' }))).toEqual([
      'Bob',
      'Eve',
    ]);
    expect(() => graph.neighbors(ada, { direction: 'up' as MemoryDirection })).toThrow(
      GraphQueryError,
    );
  });

  it('[6.4.7] traverses up to a depth, nearest first, each node once', () => {
    const ids = people();
    const ada = ids['Ada'] ?? '';
    expect(names(graph.traverse(ada, { maxDepth: 2, type: 'KNOWS' }))).toEqual([
      'Bob',
      'Eve',
      'Cem',
    ]);
    expect(names(graph.traverse(ada, { maxDepth: 9 }))).toEqual(['Bob', 'Eve', 'Cem', 'Dan']);
    expect(() => graph.traverse(ada, { maxDepth: 0 })).toThrow(GraphQueryError);
  });

  it('[6.4.8] finds a shortest path, or none', () => {
    const ids = people();
    const id = (name: string): string => ids[name] ?? '';
    expect(names(graph.shortestPath(id('Ada'), id('Dan')))).toEqual(['Ada', 'Bob', 'Cem', 'Dan']);
    expect(graph.shortestPath(id('Dan'), id('Ada'))).toBeUndefined();
    expect(names(graph.shortestPath(id('Dan'), id('Ada'), { direction: 'both' }))).toHaveLength(4);
    expect(names(graph.shortestPath(id('Ada'), id('Ada')))).toEqual(['Ada']);
  });

  it('[6.4.9] keeps unique constraints of a label', () => {
    graph.addNode('Person', { email: 'a@x' });
    graph.addUnique('Person', 'email');
    const bob = graph.addNode('Person', { email: 'b@x' });
    graph.addNode('City', { email: 'a@x' });
    const error = (() => {
      try {
        graph.addNode('Person', { email: 'a@x' });
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(GraphConstraintError);
    expect((error as GraphConstraintError).params).toMatchObject({
      database: 'social',
      op: 'add-node',
      constraint: 'Person.email',
    });
    expect(() => graph.updateNode(bob.id, { email: 'a@x' })).toThrow(GraphConstraintError);
    expect(graph.removeUnique('Person', 'email')).toBe(true);
    graph.updateNode(bob.id, { email: 'a@x' });
    expect(() => {
      graph.addUnique('Person', 'email');
    }).toThrow(GraphConstraintError);
    graph.clear();
    expect(graph.findNodes()).toEqual([]);
  });
});
