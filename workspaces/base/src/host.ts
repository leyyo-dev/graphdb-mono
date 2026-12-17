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
} from '@leyyo/core';
import { GraphUnavailableError } from './graph-unavailable.error.ts';
import type { GraphdbBase } from './base.ts';
import { graphs } from './pool.ts';

const log = logger.named('leyyo.graphdb.GraphHost');

// The pool with the methods the package uses itself.

/**
 * Puts the graph connections into the lifecycle: an eager connection (`.configure({ eager: true })`,
 * `GRAPHDB_<DRIVER>_EAGER`, `GRAPHDB_EAGER`, the memory graph by default) opens at bootstrap, any
 * other on its first call; all close at shutdown. Every connection gets a non-critical health
 * check, `graphdb-<name>`, through `healthChecks` of `@leyyo/core` (`UP` and idle until the
 * connection opens); it runs once the application plugs a health package into the core. Joins the
 * application when the package is imported; never call it yourself.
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
    // Read and checked at start, also for a connection that opens later.
    list.forEach((d) => d.$leyyo.options());
    const specs = list.map((d) => this._specOf(d));
    specs.forEach((s) => connections.register(s));
    await connections.startAll(specs);
    this._registerChecks();
  }

  /** How `connections` opens a connection, and when (its direction, whether it is eager). */
  private _specOf(db: GraphdbBase): ConnectionSpec {
    return {
      area: 'graphdb',
      name: db.name,
      open: () => db.connect(),
      probe: () => connections.probe(db),
      unavailable: () =>
        new GraphUnavailableError({ connection: db.name, driver: db.tech, op: 'down' }),
      direction: db.direction,
      isEager: db.$leyyo.isEager(),
    };
  }

  /**
   * Closes every connection; one that fails to close does not keep the others open, and its error
   * is logged as a warning.
   */
  @OnShutdown()
  async close(call?: HookCall): Promise<void> {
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
  private _registerChecks(): void {
    for (const connection of graphs.list()) {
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
