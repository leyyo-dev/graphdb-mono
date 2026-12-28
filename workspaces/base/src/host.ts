import {
  connections,
  type ConnectionSpec,
  Injectable,
  logger,
  type Connection,
  OnBootstrap,
  OnShutdown,
  healthChecks,
  type HookCall,
  OnReady,
  OnVerify,
} from '@leyyo/core';
import { GraphUnavailableError } from './graph-unavailable.error.ts';
import type { GraphdbBase } from './base.ts';
import { graphs } from './pool.ts';
import { FQN } from './leyyo/namespace.ts';

const log = logger.named(FQN.of('GraphHost'));
/** The watch of the pool (`@leyyo/core`): tells of a late attach and keeps the work it began. */
const watch = graphs.$leyyo.watch;

// The pool with the methods the package uses itself.

/**
 * Puts the graph connections into the lifecycle: an eager connection (`.configure({ eager: true })`,
 * `GRAPHDB_<DRIVER>_EAGER`, `GRAPHDB_EAGER`, the memory graph by default) opens at bootstrap, any
 * other on its first call; all close at shutdown. Every connection gets a non-critical health
 * check, `graphdb-<name>`, through `healthChecks` of `@leyyo/core` (`UP` and idle until the
 * connection opens); it runs once the application plugs a health package into the core. A
 * connection attached after `connect` ran (inside a bootstrap hook that runs after it, or while
 * the application runs) joins the same way as it is attached. Joins the application when the
 * package is imported; never call it yourself.
 */
@Injectable()
export class GraphHost {
  /**
   * Attaches the setups left without `.attach()`, reads the config of every connection (a wrong
   * config stops the start, opened or not), then opens the eager ones; any other opens on its first
   * call (its driver loads its library then). A required one that fails stops the start, an
   * optional one (`.optional()`) is tried again in the background.
   */
  @OnBootstrap()
  async connect(): Promise<void> {
    graphs.$leyyo.verify();
    const list = graphs.list();
    // From here on a connection joins as it is attached (record-39).
    watch.begin();
    watch.watch(this._startLate);
    // Read and checked at start, also for a connection that opens later.
    list.forEach((d) => d.$leyyo.options());
    const specs = list.map((d) => this._specOf(d));
    specs.forEach((s) => connections.register(s));
    await connections.startAll(specs);
    this._registerChecks();
  }

  /**
   * Waits for the connections attached after `connect` (inside a bootstrap or a ready hook): the
   * config of each was read as it was attached, and an eager one opens then. A wrong config or an
   * eager required connection that cannot open stops the start here, as in `connect`. Runs at
   * `ready` and again at `verify`, after every ready hook; one attached later still opens on its
   * first call (an eager one at once, its failure logged as an error).
   * @throws {ConfigLoadError} and the errors of an eager connection's open.
   */
  @OnReady()
  @OnVerify()
  async connectLate(call?: HookCall): Promise<void> {
    // The start ends at `verify` (and on a direct call): a late one logs its failure from then on.
    await watch.settle(call?.stage !== 'ready');
  }

  /**
   * Brings a connection attached after `connect` into the lifecycle: known to `connections` at
   * once, so its first call opens it; its config read and an eager one opened in the background,
   * waited for by `connectLate` during the start and logged as an error after it. A field, so the
   * same function is watched once however often `connect` runs.
   */
  private readonly _startLate = (db: GraphdbBase): void => {
    const spec = this._specOf(db, false);
    connections.register(spec);
    this._registerChecks([db]);
    const starting = Promise.resolve().then(() => {
      db.$leyyo.options();
      return connections.start(this._specOf(db));
    });
    watch.late(starting, (e) => {
      log.error('A graph connection attached after the start failed', e, {
        database: db.name,
        driver: db.tech,
      });
    });
  };

  /** How `connections` opens a connection, and when (its direction, whether it is eager). */
  private _specOf(db: GraphdbBase, isEager = db.$leyyo.isEager()): ConnectionSpec {
    return {
      area: 'graphdb',
      name: db.name,
      open: (signal?: AbortSignal) => db.connect(signal),
      probe: () => connections.probe(db),
      unavailable: () =>
        new GraphUnavailableError({ connection: db.name, driver: db.tech, op: 'down' }),
      direction: db.direction,
      isEager,
    };
  }

  /**
   * Closes every connection; one that fails to close does not keep the others open, and its error
   * is logged as a warning.
   */
  @OnShutdown()
  async close(call?: HookCall): Promise<void> {
    watch.unwatch();
    connections.stop('graphdb');
    // A close builds nothing: a setup left without .attach() was never started.
    const list = graphs.$leyyo.attached();
    const budget = call === undefined ? undefined : Math.max(1, Math.floor(call.timeoutMs / 2));
    const results = await Promise.allSettled(list.map((d) => d.close(budget)));
    results.forEach((r, index) => {
      if (r.status === 'rejected') {
        log.warn('A graph connection failed to close', r.reason, { database: list[index]?.name });
      }
    });
  }

  /** A non-critical check per connection, `graphdb-<name>`, registered once per process. */
  private _registerChecks(list: readonly GraphdbBase[] = graphs.list()): void {
    for (const connection of list) {
      const name = `graphdb-${connection.name}`;
      if (!healthChecks.has(name)) {
        healthChecks.register({
          name,
          critical: false,
          ...this._connectionOf(connection.name),
          check: () => connection.ping(),
        });
      }
    }
  }

  /** The state of a connection for its health check, once it was opened. */
  private _connectionOf(name: string): { connection?: Connection } {
    const connection = connections.find('graphdb', name);
    return connection === undefined ? {} : { connection };
  }
}
