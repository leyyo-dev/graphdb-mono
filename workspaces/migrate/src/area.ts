import {
  createStepBooks,
  migrateRunner,
  stepFiles,
  type MigrateArea,
  type MigrateCheck,
  type MigrateReport,
} from '@leyyo/migrate';
import { graphs, type GraphdbBase } from '@leyyo/graphdb';
import { GraphdbMigrateTarget } from './migrate-target.ts';

/** The extension of the files of each database: its own language. */
export const GRAPHDB_MIGRATE_EXTENSIONS: Readonly<Record<string, string>> = {
  neo4j: 'cypher',
  memgraph: 'cypher',
  neptune: 'cypher',
  arango: 'aql',
  arcade: 'sql',
  dgraph: 'dql',
  gremlin: 'gremlin',
};

const books = createStepBooks<GraphdbBase>('graphdb');

/**
 * The migrations of the graph connections, written in code:
 * `graphdbMigrations.define({ connection, version, name, up })`; they run with the files of the
 * connection, by version.
 */
export const graphdbMigrations = books.migrations;

/**
 * The seeds of the graph connections, written in code:
 * `graphdbSeeds.define({ connection, environments, version, name, run })`.
 */
export const graphdbSeeds = books.seeds;

/**
 * The graph area of `@leyyo/migrate`: the attached connections of `@leyyo/graphdb`, their steps in
 * code and their files in each database's language
 * (`migrations/neo4j/{connection}/V001__x.cypher`, `.aql`, `.sql` on ArcadeDB, `.dql`, `.gremlin`),
 * under the lock of `migrateLock` per connection.
 */
export const graphdbArea: MigrateArea<GraphdbBase, GraphdbBase> = {
  area: 'graphdb',
  migrations: graphdbMigrations,
  seeds: graphdbSeeds,
  /** The attached connections of the area. */
  connections: () => graphs.list(),
  /** The target of a connection: its lock, its history and how a step runs. */
  target: (db) => new GraphdbMigrateTarget(db),
  /** The file steps of a connection. */
  files: (kind, db, environment) => {
    const extension = GRAPHDB_MIGRATE_EXTENSIONS[db.tech];
    return extension === undefined
      ? []
      : stepFiles.read(
          kind,
          db.name,
          environment === undefined ? [db.tech, db.name] : [db.tech, db.name, environment],
          extension,
        );
  },
};

/** Runs the migrations and the seeds of the attached graph connections. */
export interface GraphdbMigrate {
  /**
   * Applies the pending migrations: of the connections `args` names (`--<tech> [name]`, repeated;
   * the name `main` when it is left out), or of every attached connection that has migrations.
   * @throws {DeveloperError} the developer errors of `migrateRunner.run` of `@leyyo/migrate`,
   * `leyyo.graphdb.no-compare-and-set` for a database that cannot write its history atomically,
   * the developer error of `migrateLock` when the application attached no lock store.
   * @throws {MigrateLockTimeoutError} when another process held a connection's lock too long.
   * @throws {BaseError} the error of a failing step; the steps before it stay applied.
   */
  migrate(args?: readonly string[]): Promise<readonly MigrateReport[]>;
  /**
   * Applies the pending seeds of `DEPLOY_ENV`, selected as `migrate` selects.
   * @throws {DeveloperError} the developer errors of `migrate`.
   * @throws {BaseError} the error of a failing step; the steps before it stay applied.
   */
  seed(args?: readonly string[]): Promise<readonly MigrateReport[]>;
  /**
   * Checks the migrations of every attached connection that has some against its history, without
   * the lock: a step the history has and the code does not is logged as a warning (`The history
   * has steps the code does not`). `GraphdbMigrateHost` runs it at bootstrap where the migrations
   * do not run. A history that cannot be read is logged at `debug` and skipped.
   * @throws {DeveloperError} the developer errors of the steps (`leyyo.migrate.duplicate-version`).
   */
  check(): Promise<readonly MigrateCheck[]>;
}

class GraphdbMigrateImpl implements GraphdbMigrate {
  migrate(args: readonly string[] = []): Promise<readonly MigrateReport[]> {
    return migrateRunner.run(graphdbArea, 'migration', args);
  }

  seed(args: readonly string[] = []): Promise<readonly MigrateReport[]> {
    return migrateRunner.run(graphdbArea, 'seed', args);
  }

  check(): Promise<readonly MigrateCheck[]> {
    return migrateRunner.check(graphdbArea, 'migration');
  }
}

/** The migrations and the seeds of the attached graph connections. */
export const graphdbMigrate: GraphdbMigrate = new GraphdbMigrateImpl();

// `leyyo run graphdb.migrate` and `leyyo run graphdb.seed` (`leyyo migrate graphdb`).
migrateRunner.defineTasks(graphdbArea);
