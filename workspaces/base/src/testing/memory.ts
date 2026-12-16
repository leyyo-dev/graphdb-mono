import { isDeepStrictEqual } from 'node:util';
import { DeveloperError, type HookSet } from '@leyyo/core';
import {
  GraphConstraintError,
  GraphdbBase,
  GraphQueryError,
  GraphdbSetup,
  type GraphdbSettings,
  GraphUnavailableError,
  type GraphErrorClass,
  type GraphdbHook,
  type GraphdbOpenOptions,
} from '@leyyo/graphdb';
import { MemoryDirectionItems, type MemoryDirection } from './memory-direction.ts';

/** The properties of a node or an edge. */
export type MemoryProperties = Readonly<Record<string, unknown>>;

/** A node of the memory graph; a copy, so changing it changes nothing in the graph. */
export interface MemoryNode {
  /** The id the graph gave it: `n1`, `n2`, ... */
  readonly id: string;
  /** Its labels. */
  readonly labels: readonly string[];
  /** Its properties. */
  readonly properties: MemoryProperties;
}

/** An edge of the memory graph, from one node to another; a copy like `MemoryNode`. */
export interface MemoryEdge {
  /** The id the graph gave it: `e1`, `e2`, ... */
  readonly id: string;
  /** Its type. */
  readonly type: string;
  /** The id of the node it starts at. */
  readonly from: string;
  /** The id of the node it ends at. */
  readonly to: string;
  /** Its properties. */
  readonly properties: MemoryProperties;
}

/** Which nodes `findNodes` gives: all of a label and properties, each when given. */
export interface MemoryNodeFilter {
  /** A label the node has. */
  readonly label?: string;
  /** Properties the node has, each deeply equal. */
  readonly where?: MemoryProperties;
}

/** Which edges `findEdges` gives: all of a type, ends and properties, each when given. */
export interface MemoryEdgeFilter {
  /** The type of the edge. */
  readonly type?: string;
  /** The id of the node it starts at. */
  readonly from?: string;
  /** The id of the node it ends at. */
  readonly to?: string;
  /** Properties the edge has, each deeply equal. */
  readonly where?: MemoryProperties;
}

/** Which edges a traversal follows. */
export interface MemoryTraversal {
  /** Only edges of this type; every type when missing. */
  readonly type?: string;
  /** `out` (the default), `in` or `both`. */
  readonly direction?: MemoryDirection;
}

/** A traversal of several steps. */
export interface MemoryDeepTraversal extends MemoryTraversal {
  /** The most steps from the start; `1` gives the neighbors. */
  readonly maxDepth: number;
}

/** A node as the graph keeps it. */
interface StoredNode {
  readonly id: string;
  readonly labels: Set<string>;
  properties: Record<string, unknown>;
}

/** An edge as the graph keeps it. */
interface StoredEdge {
  readonly id: string;
  readonly type: string;
  readonly from: string;
  readonly to: string;
  properties: Record<string, unknown>;
}

/**
 * The graph of `GraphdbMemory`, its `native`: nodes with labels and properties, edges with a
 * type and properties, unique constraints of a label and a property, finding by label and
 * properties, neighbors, traversals and shortest paths. It runs no query language. Every node and
 * edge it gives is a copy. Errors are the classes of `@leyyo/graphdb`.
 */
export class MemoryGraph {
  private readonly _connection: string;
  private readonly _nodes = new Map<string, StoredNode>();
  private readonly _edges = new Map<string, StoredEdge>();
  private readonly _uniques = new Map<string, Set<string>>();
  private _nextId = 0;

  /** Takes the name of its connection, for the params of its errors. */
  constructor(connection: string) {
    this._connection = connection;
  }

  /**
   * Adds a node.
   * @throws {GraphConstraintError} when a unique constraint of one of its labels fails.
   */
  addNode(labels: string | readonly string[], properties: MemoryProperties = {}): MemoryNode {
    const node: StoredNode = {
      id: `n${String(++this._nextId)}`,
      labels: new Set(typeof labels === 'string' ? [labels] : labels),
      properties: structuredClone({ ...properties }),
    };
    this._assertUnique(node, 'add-node');
    this._nodes.set(node.id, node);
    return this._nodeOf(node);
  }

  /**
   * The node of an id.
   * @throws {GraphQueryError} when there is none.
   */
  getNode(id: string): MemoryNode {
    return this._nodeOf(this._storedNode(id, 'get-node'));
  }

  /** The node of an id, or `undefined`. */
  findNode(id: string): MemoryNode | undefined {
    const node = this._nodes.get(id);
    return node === undefined ? undefined : this._nodeOf(node);
  }

  /** The nodes of a label and properties, in the order they were added. */
  findNodes(filter: MemoryNodeFilter = {}): MemoryNode[] {
    return [...this._nodes.values()]
      .filter(
        (n) =>
          (filter.label === undefined || n.labels.has(filter.label)) &&
          this._matches(n.properties, filter.where),
      )
      .map((n) => this._nodeOf(n));
  }

  /**
   * Sets properties of a node; a property set to `undefined` is removed, the others stay.
   * @throws {GraphQueryError} when there is no such node, {GraphConstraintError} when a unique
   * constraint fails.
   */
  updateNode(id: string, properties: MemoryProperties): MemoryNode {
    const node = this._storedNode(id, 'update-node');
    const next = this._merged(node.properties, properties);
    this._assertUnique({ ...node, properties: next }, 'update-node');
    node.properties = next;
    return this._nodeOf(node);
  }

  /** Removes a node and its edges; `false` when there was none. */
  removeNode(id: string): boolean {
    if (!this._nodes.delete(id)) {
      return false;
    }
    for (const edge of this._edges.values()) {
      if (edge.from === id || edge.to === id) {
        this._edges.delete(edge.id);
      }
    }
    return true;
  }

  /**
   * Adds an edge between two nodes.
   * @throws {GraphQueryError} when one of the nodes does not exist.
   */
  addEdge(type: string, from: string, to: string, properties: MemoryProperties = {}): MemoryEdge {
    this._storedNode(from, 'add-edge');
    this._storedNode(to, 'add-edge');
    const edge: StoredEdge = {
      id: `e${String(++this._nextId)}`,
      type,
      from,
      to,
      properties: structuredClone({ ...properties }),
    };
    this._edges.set(edge.id, edge);
    return this._edgeOf(edge);
  }

  /** The edges of a type, ends and properties, in the order they were added. */
  findEdges(filter: MemoryEdgeFilter = {}): MemoryEdge[] {
    return [...this._edges.values()]
      .filter(
        (e) =>
          (filter.type === undefined || e.type === filter.type) &&
          (filter.from === undefined || e.from === filter.from) &&
          (filter.to === undefined || e.to === filter.to) &&
          this._matches(e.properties, filter.where),
      )
      .map((e) => this._edgeOf(e));
  }

  /**
   * Sets properties of an edge, like `updateNode`.
   * @throws {GraphQueryError} when there is no such edge.
   */
  updateEdge(id: string, properties: MemoryProperties): MemoryEdge {
    const edge = this._edges.get(id);
    if (edge === undefined) {
      throw this._error(GraphQueryError, 'update-edge', `No edge ${id} in the memory graph`);
    }
    edge.properties = this._merged(edge.properties, properties);
    return this._edgeOf(edge);
  }

  /** Removes an edge; `false` when there was none. */
  removeEdge(id: string): boolean {
    return this._edges.delete(id);
  }

  /**
   * The nodes one edge away, each once, in the order of the edges.
   * @throws {GraphQueryError} when there is no such node.
   */
  neighbors(id: string, traversal: MemoryTraversal = {}): MemoryNode[] {
    return this.traverse(id, { ...traversal, maxDepth: 1 });
  }

  /**
   * The nodes at most `maxDepth` edges away, each once, nearest first; the start is not among
   * them.
   * @throws {GraphQueryError} when there is no such node, `maxDepth` is below 1 or the direction
   * is unknown.
   */
  traverse(id: string, traversal: MemoryDeepTraversal): MemoryNode[] {
    this._storedNode(id, 'traverse');
    this._assertTraversal(traversal, 'traverse');
    if (!Number.isInteger(traversal.maxDepth) || traversal.maxDepth < 1) {
      throw this._error(GraphQueryError, 'traverse', 'maxDepth of a traversal is 1 or more');
    }
    const seen = new Set([id]);
    const found: string[] = [];
    let level = [id];
    for (let depth = 0; depth < traversal.maxDepth && level.length > 0; depth++) {
      const next: string[] = [];
      for (const current of level) {
        for (const other of this._stepsOf(current, traversal)) {
          if (!seen.has(other)) {
            seen.add(other);
            next.push(other);
          }
        }
      }
      found.push(...next);
      level = next;
    }
    return found.map((n) => this.getNode(n));
  }

  /**
   * The nodes of a shortest path, both ends included, or `undefined` when there is none.
   * @throws {GraphQueryError} when one of the nodes does not exist or the direction is unknown.
   */
  shortestPath(
    from: string,
    to: string,
    traversal: MemoryTraversal = {},
  ): MemoryNode[] | undefined {
    this._storedNode(from, 'shortest-path');
    this._storedNode(to, 'shortest-path');
    this._assertTraversal(traversal, 'shortest-path');
    const previous = new Map<string, string | undefined>([[from, undefined]]);
    const queue = [from];
    for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
      if (current === to) {
        const path: string[] = [];
        for (let at: string | undefined = to; at !== undefined; at = previous.get(at)) {
          path.unshift(at);
        }
        return path.map((n) => this.getNode(n));
      }
      for (const other of this._stepsOf(current, traversal)) {
        if (!previous.has(other)) {
          previous.set(other, current);
          queue.push(other);
        }
      }
    }
    return undefined;
  }

  /**
   * Makes a property unique among the nodes of a label, like a unique constraint of a database.
   * @throws {GraphConstraintError} when the nodes already break it.
   */
  addUnique(label: string, property: string): void {
    const properties = this._uniques.get(label) ?? new Set<string>();
    properties.add(property);
    this._uniques.set(label, properties);
    try {
      for (const node of this._nodes.values()) {
        this._assertUnique(node, 'add-unique');
      }
    } catch (e) {
      properties.delete(property);
      throw e;
    }
  }

  /** Removes a unique constraint; `false` when there was none. */
  removeUnique(label: string, property: string): boolean {
    return this._uniques.get(label)?.delete(property) ?? false;
  }

  /** Removes every node, edge and constraint. */
  clear(): void {
    this._nodes.clear();
    this._edges.clear();
    this._uniques.clear();
  }

  /** The ids of the nodes one step away from a node. */
  private _stepsOf(id: string, traversal: MemoryTraversal): string[] {
    const direction = traversal.direction ?? 'out';
    const steps: string[] = [];
    for (const edge of this._edges.values()) {
      if (traversal.type !== undefined && edge.type !== traversal.type) {
        continue;
      }
      if (edge.from === id && direction !== 'in') {
        steps.push(edge.to);
      } else if (edge.to === id && direction !== 'out') {
        steps.push(edge.from);
      }
    }
    return steps;
  }

  /** Refuses an unknown direction, which a caller without types may give. */
  private _assertTraversal(traversal: MemoryTraversal, op: string): void {
    const direction = traversal.direction;
    if (
      direction !== undefined &&
      !(MemoryDirectionItems as readonly string[]).includes(direction)
    ) {
      throw this._error(GraphQueryError, op, `Unknown direction of a traversal: ${direction}`);
    }
  }

  /** The stored node of an id, or a `GraphQueryError`. */
  private _storedNode(id: string, op: string): StoredNode {
    const node = this._nodes.get(id);
    if (node === undefined) {
      throw this._error(GraphQueryError, op, `No node ${id} in the memory graph`);
    }
    return node;
  }

  /** Refuses a node that breaks a unique constraint of one of its labels. */
  private _assertUnique(node: StoredNode, op: string): void {
    for (const label of node.labels) {
      for (const property of this._uniques.get(label) ?? []) {
        const value = node.properties[property];
        if (value === undefined) {
          continue;
        }
        for (const other of this._nodes.values()) {
          if (
            other.id !== node.id &&
            other.labels.has(label) &&
            isDeepStrictEqual(other.properties[property], value)
          ) {
            throw this._error(
              GraphConstraintError,
              op,
              `Node ${other.id} already has ${label}.${property} of this value`,
              `${label}.${property}`,
            );
          }
        }
      }
    }
  }

  /** Whether properties have every given one, deeply equal. */
  private _matches(
    properties: Record<string, unknown>,
    where: MemoryProperties | undefined,
  ): boolean {
    return (
      where === undefined ||
      Object.entries(where).every(([k, v]) => isDeepStrictEqual(properties[k], v))
    );
  }

  /** Properties with changes over them; `undefined` removes one. */
  private _merged(
    current: Record<string, unknown>,
    changes: MemoryProperties,
  ): Record<string, unknown> {
    const next = { ...current, ...structuredClone({ ...changes }) };
    return Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined));
  }

  private _nodeOf(node: StoredNode): MemoryNode {
    return { id: node.id, labels: [...node.labels], properties: structuredClone(node.properties) };
  }

  private _edgeOf(edge: StoredEdge): MemoryEdge {
    return { ...edge, properties: structuredClone(edge.properties) };
  }

  private _error(
    cls: GraphErrorClass,
    op: string,
    message: string,
    constraint?: string,
  ): InstanceType<GraphErrorClass> {
    return new cls(message, {
      connection: this._connection,
      driver: 'memory',
      op,
      ...(constraint === undefined ? {} : { constraint }),
    });
  }
}

/**
 * The options of a memory graph: only when it opens. It opens at start unless `eager: false` (or
 * `GRAPHDB_EAGER`) says otherwise.
 */
export type GraphdbMemoryOptions = GraphdbOpenOptions;

/** The setup of `GraphdbMemory`: `.configure({})` (or `{ eager: false }`) and `.attach()`. */
export class GraphdbMemorySetup extends GraphdbSetup<GraphdbMemory, GraphdbMemoryOptions> {}

/**
 * A graph database in memory, for tests of code that uses a graph database:
 * `GraphdbMemory.create('social').configure({}).attach()`. It has no config. It runs no query language: `execute` refuses
 * every query, and code works on `native`, a `MemoryGraph`. The graph lives as long as the
 * connection object; closing and opening keeps it.
 */
export class GraphdbMemory extends GraphdbBase<MemoryGraph, GraphdbMemoryOptions> {
  protected readonly pingQuery: string = '';
  private readonly _graph: MemoryGraph;
  /** Opens at start unless `eager: false` (or `GRAPHDB_EAGER`) says otherwise. */
  static override defaultEager = true;

  /** The setup of a memory graph. */
  static create(name?: string): GraphdbMemorySetup {
    return new GraphdbMemorySetup(
      name,
      (settings, n, _native, hooks) => new GraphdbMemory(n, settings, hooks),
      undefined,
    );
  }

  protected constructor(
    name: string,
    settings: GraphdbSettings<GraphdbMemoryOptions, GraphdbMemoryOptions>,
    hooks?: HookSet<GraphdbHook>,
  ) {
    super('memory', name, settings, undefined, hooks);
    this._graph = new MemoryGraph(this.name);
  }

  /**
   * Answers while the connection is open; one left for its first call (`eager: false`) opens here.
   * @throws {GraphUnavailableError} when it is closed.
   */
  override async ping(): Promise<void> {
    await this.openOnFirstUse();
    if (!this.isConnected) {
      throw new GraphUnavailableError({ connection: this.name, driver: this.tech, op: 'ping' });
    }
  }

  protected open(): Promise<MemoryGraph> {
    return Promise.resolve(this._graph);
  }

  protected shut(): Promise<void> {
    return Promise.resolve();
  }

  /** @throws {DeveloperError} `leyyo.graphdb.memory.no-query`: the memory graph runs no query. */
  protected run<R>(): Promise<R[]> {
    return Promise.reject(
      new DeveloperError(
        'leyyo.graphdb.memory.no-query',
        'The memory graph runs no query language; use its native MemoryGraph',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'GraphdbMemory stands in for a graph database in tests; it keeps nodes and edges in memory and parses no query language.',
          fix: 'Use its native MemoryGraph in the test (db.native), or run the test against a driver with a server, e.g. GraphdbNeo4j.configure({ url, user, password }).',
        },
      ),
    );
  }

  protected readRecord(graph: MemoryGraph, key: string): Promise<string | undefined> {
    return Promise.resolve(this._recordsOf(graph).get(key));
  }

  protected writeRecordIf(
    graph: MemoryGraph,
    key: string,
    expected: string | undefined,
    next: string | undefined,
  ): Promise<boolean> {
    const records = this._recordsOf(graph);
    if (records.get(key) !== expected) {
      return Promise.resolve(false);
    }
    if (next === undefined) {
      records.delete(key);
    } else {
      records.set(key, next);
    }
    return Promise.resolve(true);
  }

  protected errorClassOf(): GraphErrorClass | undefined {
    return undefined;
  }

  /** The records of a graph, kept beside its nodes. */
  private _recordsOf(graph: MemoryGraph): Map<string, string> {
    let records = MEMORY_RECORDS.get(graph);
    if (records === undefined) {
      records = new Map();
      MEMORY_RECORDS.set(graph, records);
    }
    return records;
  }
}

/** The records of each memory graph (`getRecord`, `setRecordIf`). */
const MEMORY_RECORDS = new WeakMap<MemoryGraph, Map<string, string>>();
