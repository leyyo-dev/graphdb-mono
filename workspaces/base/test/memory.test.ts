import { afterEach, beforeEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  GraphConstraintError,
  GraphHost,
  GraphQueryError,
  graphs,
  type GraphExecutor,
} from '@leyyo/graphdb';
import {
  GraphdbMemory,
  type MemoryDirection,
  type MemoryGraph,
  type MemoryNode,
} from '@leyyo/graphdb/testing';
import { graphSuite } from '@leyyo/graphdb-testing';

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

describe('memory graph streams', () => {
  afterEach(() => {
    graphs.$testReset();
  });

  test('[graphdb-t227] the memory graph runs no query language: a stream is refused as execute is, at its first read', async () => {
    const db = GraphdbMemory.create('routes').configure({}).attach();
    await db.connect();
    const rows = db.stream('MATCH (s:Stop) RETURN s')[Symbol.asyncIterator]();
    assert.equal(
      await testTool.rejectionCodeOf(() => rows.next()),
      'leyyo.graphdb.memory.no-query',
    );
    assert.equal(
      await testTool.rejectionCodeOf(() => db.execute('MATCH (s:Stop) RETURN s')),
      'leyyo.graphdb.memory.no-query',
    );
    await db.close();
  });
});

describe('memory graph', () => {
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

  test('[graphdb-t78] attaches without .configure(...), opens with the host and keeps its graph over a close', async () => {
    assert.equal(db.isConnected, true);
    graph.addNode('Person', { name: 'Ada' });
    await db.close();
    await db.connect();
    testMatch.same(names(db.native.findNodes()), ['Ada']);
  });

  test('[graphdb-t79] refuses every query with a developer error', async () => {
    assert.equal(
      await testTool.rejectionCodeOf(db.execute('MATCH (n) RETURN n')),
      'leyyo.graphdb.memory.no-query',
    );
  });

  test('[graphdb-t80] finds nodes by label and properties, and gives copies', () => {
    const ada = graph.addNode(['Person', 'Admin'], { name: 'Ada', tags: ['a'] });
    graph.addNode('Person', { name: 'Bob', tags: ['b'] });
    graph.addNode('City', { name: 'Ankara' });
    testMatch.same(names(graph.findNodes({ label: 'Person' })), ['Ada', 'Bob']);
    testMatch.same(names(graph.findNodes({ label: 'Admin' })), ['Ada']);
    testMatch.same(names(graph.findNodes({ where: { tags: ['b'] } })), ['Bob']);
    (ada.properties['tags'] as string[]).push('changed');
    testMatch.same(graph.getNode(ada.id).properties, { name: 'Ada', tags: ['a'] });
    assert.equal(graph.findNode('n999'), undefined);
    assert.throws(() => graph.getNode('n999'), GraphQueryError);
  });

  test('[graphdb-t81] updates and removes properties, and removes a node with its edges', () => {
    const ids = people();
    const bob = ids['Bob'] ?? '';
    testMatch.same(graph.updateNode(bob, { age: 30, name: undefined }).properties, { age: 30 });
    assert.equal(graph.removeNode(bob), true);
    assert.equal(graph.removeNode(bob), false);
    testMatch.same(
      graph.findEdges().map((e) => e.type),
      ['KNOWS', 'KNOWS'],
    );
  });

  test('[graphdb-t82] finds and updates edges', () => {
    const ids = people();
    const [knows] = graph.findEdges({ from: ids['Ada'] ?? '', where: { since: 2020 } });
    assert.equal(knows?.to, ids['Bob']);
    testMatch.same(graph.updateEdge(knows?.id ?? '', { since: 2021 }).properties, { since: 2021 });
    assert.equal(graph.findEdges({ type: 'LIKES' }).length, 1);
    assert.equal(graph.removeEdge(knows?.id ?? ''), true);
    assert.throws(() => graph.addEdge('KNOWS', ids['Ada'] ?? '', 'n999'), GraphQueryError);
  });

  test('[graphdb-t83] gives neighbors by type and direction', () => {
    const ids = people();
    const ada = ids['Ada'] ?? '';
    testMatch.same(names(graph.neighbors(ada)), ['Bob', 'Eve']);
    testMatch.same(names(graph.neighbors(ada, { direction: 'in' })), ['Bob']);
    testMatch.same(names(graph.neighbors(ada, { type: 'KNOWS', direction: 'both' })), [
      'Bob',
      'Eve',
    ]);
    assert.throws(
      () => graph.neighbors(ada, { direction: 'up' as MemoryDirection }),
      GraphQueryError,
    );
  });

  test('[graphdb-t84] traverses up to a depth, nearest first, each node once', () => {
    const ids = people();
    const ada = ids['Ada'] ?? '';
    testMatch.same(names(graph.traverse(ada, { maxDepth: 2, type: 'KNOWS' })), [
      'Bob',
      'Eve',
      'Cem',
    ]);
    testMatch.same(names(graph.traverse(ada, { maxDepth: 9 })), ['Bob', 'Eve', 'Cem', 'Dan']);
    assert.throws(() => graph.traverse(ada, { maxDepth: 0 }), GraphQueryError);
  });

  test('[graphdb-t85] finds a shortest path, or none', () => {
    const ids = people();
    const id = (name: string): string => ids[name] ?? '';
    testMatch.same(names(graph.shortestPath(id('Ada'), id('Dan'))), ['Ada', 'Bob', 'Cem', 'Dan']);
    assert.equal(graph.shortestPath(id('Dan'), id('Ada')), undefined);
    assert.equal(names(graph.shortestPath(id('Dan'), id('Ada'), { direction: 'both' })).length, 4);
    testMatch.same(names(graph.shortestPath(id('Ada'), id('Ada'))), ['Ada']);
  });

  test('[graphdb-t86] keeps unique constraints of a label', () => {
    graph.addNode('Person', { email: 'a@x' });
    graph.addUnique('Person', 'email');
    const bob = graph.addNode('Person', { email: 'b@x' });
    graph.addNode('City', { email: 'a@x' });
    const error = testTool.errorOf(() => graph.addNode('Person', { email: 'a@x' }));
    assert.ok(error instanceof GraphConstraintError);
    testMatch.like(error.params, {
      connection: 'social',
      op: 'add-node',
      constraint: 'Person.email',
    });
    assert.throws(() => graph.updateNode(bob.id, { email: 'a@x' }), GraphConstraintError);
    assert.equal(graph.removeUnique('Person', 'email'), true);
    graph.updateNode(bob.id, { email: 'a@x' });
    assert.throws(() => {
      graph.addUnique('Person', 'email');
    }, GraphConstraintError);
    graph.clear();
    testMatch.same(graph.findNodes(), []);
  });
});
