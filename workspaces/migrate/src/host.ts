import {
  config,
  developerWarnings,
  Injectable,
  logger,
  OnBootstrap,
  tasks,
  testResets,
} from '@leyyo/core';
import { GraphHost, graphs, type GraphdbBase } from '@leyyo/graphdb';
import { migrateHooks } from '@leyyo/migrate';
import { graphdbMigrate } from './area.ts';
import { GraphdbMigrateConfig, GraphdbSeedConfig } from './config.ts';

/** The longest timeout a Node.js timer takes: the hooks wait as long as the steps take. */
const MAX_TIMER_MS = 2_147_483_647;

const log = logger.named('leyyo.graphdb-migrate.GraphdbLateSources');

/**
 * The connections attached after the one pass of the start: the migrations run once, in
 * `GraphdbMigrateHost.migrate`, and the seeds once, at the end of bootstrap, so a connection
 * attached after a pass gets none of its steps. It says so once per connection
 * (`leyyo.graphdb.migrate.late.source`); nothing is run and nothing is opened for it (record-39).
 */
class GraphdbLateSources {
  /** Whether the migrations' pass of this start ran. */
  private _isMigrated = false;
  /** Whether the seeds' pass of this start ran. */
  private _isSeeded = false;

  /** A start begins: no pass ran yet. */
  reset(): void {
    this._isMigrated = false;
    this._isSeeded = false;
  }

  /**
   * Asks the pool to tell of every connection attached from now on (`observe` of its watch).
   * `GraphHost` ends it as it stops.
   */
  watchLate(): void {
    graphs.$leyyo.watch.observe(this._warnLate, (e) => {
      log.error('The warning of a graph connection attached after the start failed', e);
    });
  }

  /** The migrations' pass ran: a connection attached from now on gets no migrations. */
  finishMigrations(): void {
    this._isMigrated = true;
  }

  /** The seeds' pass ran: a connection attached from now on gets no seeds. */
  finishSeeds(): void {
    this._isSeeded = true;
  }

  /**
   * Says once per connection which steps of the start one attached after their pass missed. A
   * field, so the same function observes once however often the host starts.
   */
  private readonly _warnLate = (database: GraphdbBase): void => {
    const skipped = [
      ...(this._isMigrated && config.get(GraphdbMigrateConfig).onStart ? ['migrations'] : []),
      ...(this._isSeeded && config.get(GraphdbSeedConfig).onStart ? ['seeds'] : []),
    ];
    if (skipped.length === 0) {
      // Attached before the passes, or nothing runs at start (the check of the history alone is
      // not worth a warning).
      return;
    }
    developerWarnings.warn(
      'leyyo.graphdb.migrate.late.source',
      `The graph connection ${database.name} (${database.tech}) was attached after the start ran its steps: its ${skipped.join(' and ')} did not run`,
      {
        connection: database.name,
        driver: database.tech,
        skipped,
        hint: 'The steps of the start (GRAPHDB_MIGRATE_ON_START, GRAPHDB_SEED_ON_START) run once, for the connections attached before GraphdbMigrateHost ran (the seeds: before the end of bootstrap); one attached later gets none, and nothing counted its pending steps: that needs its history, so an open connection.',
        fix: `Call await graphdbMigrate.migrate(['--${database.tech}', '${database.name}']) (and graphdbMigrate.seed with the same arguments) after the attach, or attach the connection in a bootstrap hook that says before: [GraphHost].`,
      },
    );
  };
}

/** Which passes of the start ran, and the warning of a connection attached after them. */
const graphdbLateSources = new GraphdbLateSources();

// Back to the start in a test: testResets.$testRun() of @leyyo/core.
testResets.register('leyyo.graphdb-migrate.graphdbLateSources', () => {
  graphdbLateSources.reset();
});

/**
 * Applies the migrations at bootstrap when `GRAPHDB_MIGRATE_ON_START` is on: after `GraphHost`
 * registered the connections, before the ready stage. A connection with steps opens here, on the
 * first call of its run (a connection opens on its first call otherwise); one without steps stays
 * as it is. With it off, it checks them
 * instead (`GRAPHDB_MIGRATE_SHOULD_CHECK`, on by default): a step the history has and the code
 * does not is a warning, so a pod of an older image says its schema is ahead of it. A connection
 * attached after it ran (inside a later hook, or while the application runs) gets no migrations,
 * and one attached after the seeds ran no seeds: the application calls
 * `graphdbMigrate.migrate(['--<tech>', name])` itself, and a developer warning says so once per
 * connection (`leyyo.graphdb.migrate.late.source`). A run of `leyyo run` skips all of it. Joins
 * the application when the package is imported.
 */
@Injectable()
export class GraphdbMigrateHost {
  /**
   * Applies the pending migrations of every attached connection, when asked to; the connections
   * with steps open for it. Checks them against the history otherwise.
   * @throws {BaseError} the error of a connection that cannot open, or of a failing step, which
   * stops the start.
   */
  @OnBootstrap({ after: [GraphHost], timeoutMs: MAX_TIMER_MS })
  async migrate(): Promise<void> {
    graphdbLateSources.reset();
    if (tasks.isTask) {
      return;
    }
    graphdbLateSources.watchLate();
    const options = config.get(GraphdbMigrateConfig);
    if (options.onStart) {
      await graphdbMigrate.migrate();
    } else if (options.shouldCheck) {
      await graphdbMigrate.check();
    }
    // The one pass: a connection attached from here on is warned of, never migrated.
    graphdbLateSources.finishMigrations();
  }
}

/**
 * Applies the seeds of `DEPLOY_ENV` at the end of bootstrap when `GRAPHDB_SEED_ON_START` is on:
 * after the migrations and every other bootstrap hook (but the seeds of the other areas), before the
 * ready stage. A run of `leyyo run` skips it. Joins the application when the package is imported.
 */
@Injectable()
export class GraphdbSeedHost {
  /**
   * Applies the pending seeds of every attached connection, when asked to; the connections with
   * steps open for it.
   */
  @OnBootstrap(migrateHooks.seedHook(() => GraphdbSeedHost, MAX_TIMER_MS))
  async seed(): Promise<void> {
    if (!tasks.isTask && config.get(GraphdbSeedConfig).onStart) {
      await graphdbMigrate.seed();
    }
    graphdbLateSources.finishSeeds();
  }
}
