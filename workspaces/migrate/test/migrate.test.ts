import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { strict as assert } from 'node:assert';
import {
  config,
  OnReady,
  Injectable,
  logger,
  connections,
  developerWarnings,
  Logger,
  packageAssets,
  tasks,
  type DeveloperError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { GraphHost, graphs, type GraphdbBase } from '@leyyo/graphdb';
import { GraphdbMemory } from '@leyyo/graphdb/testing';
import { GraphdbNeo4j } from '@leyyo/graphdb-neo4j';
import { locks } from '@leyyo/lock';
import { fakeLockClock } from '@leyyo/lock-testing';
import { MigrateLeaseLostError } from '@leyyo/migrate';
import {
  GRAPHDB_MIGRATE_HISTORY_KEY,
  graphdbMigrate,
  GraphdbMigrateHost,
  GraphdbSeedHost,
  GraphdbMigrateTarget,
  graphdbMigrations,
  graphdbSeeds,
  statementSplitter,
} from '@leyyo/graphdb-migrate';
import { vitestKit } from '@leyyo/test/vitest';

/** An open memory graph of Velo's catalog. */
async function memory(name?: string): Promise<GraphdbBase> {
  const db = GraphdbMemory.create(name).configure({}).attach();
  await db.connect();
  return db;
}

/** A migration that notes it ran. */
function brandsMigration(ran: string[], version = 1): void {
  graphdbMigrations.define({
    connection: 'main',
    version,
    name: `brands-${String(version)}`,
    up: () => {
      ran.push(String(version));
      return Promise.resolve();
    },
  });
}

beforeEach(() => {
  config.load({ sources: [testTool.source({ DEPLOY_ENV: 'test' }, 'env')] });
  locks.attachMemory();
});

afterEach(async () => {
  vi.useRealTimers();
  await Promise.allSettled(graphs.list().map((d) => d.close()));
  connections.$testReset();
  graphs.$testReset();
  graphdbMigrations.$testReset();
  graphdbSeeds.$testReset();
  config.$testReset();
  locks.$testReset();
});

describe('migrations of a graph connection', () => {
  test('[graphdb-t122] steps in code run once, by version, recorded in the history record', async () => {
    const db = await memory();
    const ran: string[] = [];
    brandsMigration(ran, 2);
    brandsMigration(ran, 1);
    const [report] = await graphdbMigrate.migrate();
    assert.equal(report?.area, 'graphdb');
    testMatch.same(ran, ['1', '2']);
    testMatch.same((await graphdbMigrate.migrate())[0]?.applied, []);
    testMatch.same(ran, ['1', '2']);
    const history = JSON.parse((await db.getRecord(GRAPHDB_MIGRATE_HISTORY_KEY)) ?? '{}') as Record<
      string,
      { name: string }
    >;
    testMatch.same(Object.keys(history).sort(), ['migration:1', 'migration:2']);
    assert.equal(history['migration:1']?.name, 'brands-1');
    // The lock is freed after the run.
    assert.notEqual(await locks.tryAcquire('migrate:memory/main'), undefined);
  });

  test('[graphdb-t176] the run holds migrate:<tech>/<name> of the lock store: it waits for another pod, and takes the lock of a dead one once its lease ends', async () => {
    locks.$testReset();
    const clock = fakeLockClock(1_000_000);
    locks.attachMemory('main', { clock });
    await memory();
    // A pod that died while it held the lock: its lease is never renewed.
    assert.notEqual(await locks.tryAcquire('migrate:memory/main', { leaseMs: 90_000 }), undefined);
    const ran: string[] = [];
    brandsMigration(ran);
    const run = graphdbMigrate.migrate();
    await sleep(100);
    testMatch.same(ran, []);
    clock.advance(90_001);
    await run;
    testMatch.same(ran, ['1']);
  });

  test('[graphdb-t124] seeds of DEPLOY_ENV on the connections named, and the tasks of the area', async () => {
    await memory();
    await memory('reviews');
    const seeded: string[] = [];
    graphdbSeeds.define({
      connection: 'reviews',
      environments: ['test'],
      version: 1,
      name: 'demo-reviews',
      run: (db) => {
        seeded.push(db.name);
        return Promise.resolve();
      },
    });
    const reports = await graphdbMigrate.seed(['--memory', 'reviews']);
    assert.equal(reports.length, 1);
    testMatch.same(seeded, ['reviews']);
    assert.ok(tasks.find('graphdb.migrate') !== undefined);
    assert.ok(tasks.find('graphdb.seed') !== undefined);
  });
});

describe('files', () => {
  test('[graphdb-t125] statements are cut at ; outside quotes and comments', () => {
    testMatch.same(
      statementSplitter.split(`// the brands of the catalog
CREATE CONSTRAINT brand_id IF NOT EXISTS FOR (b:Brand) REQUIRE b.id IS UNIQUE;
MERGE (b:Brand {id: 'velo'}) SET b.name = 'Velo; bikes' /* ; */;
-- AQL and SQL comments too
`),
      [
        '// the brands of the catalog\nCREATE CONSTRAINT brand_id IF NOT EXISTS FOR (b:Brand) REQUIRE b.id IS UNIQUE',
        "MERGE (b:Brand {id: 'velo'}) SET b.name = 'Velo; bikes' /* ; */",
      ],
    );
  });
});

// The server test runs when GRAPHDB_NEO4J_URL is set (ly-neo4j, neo4j://127.0.0.1:37687).
const neo4j = testTool.envOf('GRAPHDB_NEO4J');

describe.skipIf(neo4j['url'] === undefined)('Neo4j', () => {
  vitestKit.useRealRun({
    package: '@leyyo/graphdb-migrate',
    target: 'Neo4j 5 (neo4j:5)',
    kind: 'container',
  });
  test('[graphdb-t126] Cypher files and steps in code run by version, with a checksum; a changed file stops the run', async () => {
    const appDir = mkdtempSync(join(tmpdir(), 'leyyo-graphdb-migrate-'));
    packageAssets.useAppDir(appDir);
    const suffix = `${String(process.pid)}${String(Date.now())}`;
    const name = `m${suffix}`;
    const write = (path: string, text: string): void => {
      const full = join(appDir, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, text);
    };
    const db = GraphdbNeo4j.create(name)
      .configure({ ...neo4j, url: neo4j['url'] ?? '' })
      .attach();
    await db.connect();
    const label = `VeloBrand${suffix}`;
    try {
      const v1 = `CREATE CONSTRAINT brand_${suffix} IF NOT EXISTS FOR (b:${label}) REQUIRE b.id IS UNIQUE;\nMERGE (b:${label} {id: 'velo'}) SET b.name = 'Velo; bikes';\n`;
      write(`migrations/neo4j/${name}/V001__brands.cypher`, v1);
      graphdbMigrations.define({
        connection: name,
        version: 2,
        name: 'second-brand',
        up: async (d) => {
          await d.execute(`MERGE (b:${label} {id: 'urban'}) SET b.name = 'Urban'`);
        },
      });
      // The check reads a missing history as empty, without the lock.
      testMatch.same(await new GraphdbMigrateTarget(db).applied(), []);
      const [report] = await graphdbMigrate.migrate(['--neo4j', name]);
      testMatch.same(
        report?.applied.map((a) => a.name),
        ['brands', 'second-brand'],
      );
      const { rows } = await db.execute<{ n: unknown }>(`MATCH (b:${label}) RETURN count(b) AS n`);
      assert.equal(Number(rows[0]?.n), 2);
      testMatch.same((await new GraphdbMigrateTarget(db).applied()).map((r) => r.name).sort(), [
        'brands',
        'second-brand',
      ]);
      write(`migrations/neo4j/${name}/V001__brands.cypher`, `${v1}// changed\n`);
      const error = await testTool.rejectionOf(graphdbMigrate.migrate(['--neo4j', name]));
      assert.equal((error as DeveloperError).code, 'leyyo.migrate.changed-checksum');
    } finally {
      await db.execute(`MATCH (b:${label}) DETACH DELETE b`).catch(() => undefined);
      await db.execute(`DROP CONSTRAINT brand_${suffix} IF EXISTS`).catch(() => undefined);
      const history = await db.getRecord(GRAPHDB_MIGRATE_HISTORY_KEY).catch(() => undefined);
      if (history !== undefined) {
        await db.setRecordIf(GRAPHDB_MIGRATE_HISTORY_KEY, history, undefined).catch(() => false);
      }
      rmSync(appDir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('a history written by another runner', () => {
  test('[graphdb-t163] a lost compare of the history stops the run; nothing is taken as recorded', async () => {
    const db = await memory();
    const ran: string[] = [];
    brandsMigration(ran, 1);
    brandsMigration(ran, 2);
    const other = JSON.stringify({
      'migration:1': {
        name: 'other',
        checksum: null,
        appliedAt: '2026-11-26T00:00:00.000Z',
        durationMs: 1,
      },
    });
    const write = db.setRecordIf.bind(db);
    vi.spyOn(db, 'setRecordIf').mockImplementation(async (key, expected, value) => {
      if (key === GRAPHDB_MIGRATE_HISTORY_KEY && value !== other) {
        // Another runner records the step between this run's read and its write.
        await write(key, expected, other);
      }
      return write(key, expected, value);
    });
    const failure = await testTool.rejectionOf(graphdbMigrate.migrate());
    assert.ok(failure instanceof MigrateLeaseLostError);
    // The next step never ran, and the other runner's history stands as it wrote it.
    testMatch.same(ran, ['1']);
    assert.equal(await db.getRecord(GRAPHDB_MIGRATE_HISTORY_KEY), other);
  });
});

describe('the migrations at start', () => {
  test('[graphdb-t215] without GRAPHDB_MIGRATE_ON_START the host reads the history without the lock and warns of steps the code lacks; a missing history stays missing', async () => {
    const db = await memory();
    const ran: string[] = [];
    brandsMigration(ran);
    const warn = vi.fn();
    vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
      warn,
    );
    try {
      // No history yet: nothing to warn about, nothing applied, nothing written.
      await new GraphdbMigrateHost().migrate();
      testMatch.same(ran, []);
      assert.equal(warn.mock.calls.length, 0);
      testMatch.same(await new GraphdbMigrateTarget(db).applied(), []);
      assert.equal(await db.getRecord(GRAPHDB_MIGRATE_HISTORY_KEY), undefined);
      brandsMigration(ran, 2);
      await graphdbMigrate.migrate();
      // A pod of an older image knows step 1 only; another pod holds the lock, which the check
      // does not wait for.
      graphdbMigrations.$testReset();
      brandsMigration(ran);
      await locks.tryAcquire('migrate:memory/main', { leaseMs: 90_000 });
      await new GraphdbMigrateHost().migrate();
      assert.equal(warn.mock.calls[0]?.[0], 'The history has steps the code does not');
      testMatch.like(warn.mock.calls[0][1], {
        area: 'graphdb',
        tech: 'memory',
        connection: 'main',
        versions: [2],
        latest: 1,
      });
      testMatch.same(
        (await graphdbMigrate.check()).map((c) => [c.connection, c.unknown.map((r) => r.name)]),
        [['main', ['brands-2']]],
      );
      // Turned off, nothing is read.
      config.$testReset();
      config.load({
        sources: [
          testTool.source({ DEPLOY_ENV: 'test', GRAPHDB_MIGRATE_SHOULD_CHECK: 'false' }, 'env'),
        ],
      });
      warn.mockClear();
      await new GraphdbMigrateHost().migrate();
      assert.equal(warn.mock.calls.length, 0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  test('[graphdb-t167] GRAPHDB_MIGRATE_ON_START opens the connections with steps; one without steps, or a start without it and without the check, leaves them idle', async () => {
    const ran: string[] = [];
    brandsMigration(ran);
    config.$testReset();
    config.load({
      sources: [testTool.source({ DEPLOY_ENV: 'test', GRAPHDB_MIGRATE_ON_START: 'true' }, 'env')],
    });
    const main = GraphdbMemory.create().configure({ eager: false }).attach();
    const other = GraphdbMemory.create('other').configure({ eager: false }).attach();
    await new GraphHost().connect();
    assert.equal(main.isConnected, false);
    await new GraphdbMigrateHost().migrate();
    assert.equal(main.isConnected, true);
    assert.equal(other.isConnected, false);
    assert.equal(connections.find('graphdb', 'other')?.isIdle, true);
    testMatch.same(ran, ['1']);
    await main.close();
    connections.$testReset();
    graphs.$testReset();
    config.$testReset();
    // Without it and without the check, which reads the history and so opens the connection,
    // they stay idle.
    config.load({
      sources: [
        testTool.source({ DEPLOY_ENV: 'test', GRAPHDB_MIGRATE_SHOULD_CHECK: 'false' }, 'env'),
      ],
    });
    const idle = GraphdbMemory.create().configure({ eager: false }).attach();
    await new GraphHost().connect();
    await new GraphdbMigrateHost().migrate();
    assert.equal(idle.isConnected, false);
    testMatch.same(ran, ['1']);
  });

  test('[graphdb-t234] a connection attached while the application runs is warned of once (its steps did not run), opens on its first call and closes at shutdown', async () => {
    config.$testReset();
    config.load({
      sources: [
        testTool.source(
          {
            DEPLOY_ENV: 'test',
            GRAPHDB_MIGRATE_ON_START: 'true',
            GRAPHDB_SEED_ON_START: 'true',
          },
          'env',
        ),
      ],
    });
    GraphdbMemory.create().configure({ eager: false }).attach();
    developerWarnings.$testReset();
    const warn = vi.spyOn(developerWarnings, 'warn');
    const lifecycle = testTool.lifecycle([GraphdbSeedHost, GraphdbMigrateHost, GraphHost]);
    await lifecycle.start();
    const runtime = GraphdbMemory.create('runtime').configure({ eager: false }).attach();
    try {
      const late = warn.mock.calls.filter((c) => c[0] === 'leyyo.graphdb.migrate.late.source');
      assert.equal(late.length, 1);
      testMatch.like(late[0]?.[2], {
        connection: 'runtime',
        driver: 'memory',
        skipped: ['migrations', 'seeds'],
      });
      assert.match(
        String(late[0]?.[2]?.['fix']),
        /graphdbMigrate\.migrate\(\['--memory', 'runtime'\]\)/,
      );
      // Nothing ran and nothing was opened for it; its first call opens it.
      assert.equal(runtime.isConnected, false);
      assert.equal(connections.find('graphdb', 'runtime')?.isIdle, true);
      await runtime.ping();
      assert.equal(runtime.isConnected, true);
    } finally {
      await lifecycle.stop();
    }
    assert.equal(runtime.isConnected, false);
    // Stopped: the host of the pool ended the watch, the observer with it.
    GraphdbMemory.create('after-stop').configure({ eager: false }).attach();
    assert.equal(
      warn.mock.calls.filter((c) => c[0] === 'leyyo.graphdb.migrate.late.source').length,
      1,
    );
    warn.mockRestore();
    developerWarnings.$testReset();
  });

  test('[graphdb-t235] the warning of a graph connection attached after the steps is really logged by the core, under a key it takes, and the start goes on', async () => {
    @Injectable()
    class LateSetup {
      /** Attaches after the passes of the start, while it still goes on. */
      @OnReady()
      attach(): void {
        GraphdbMemory.create('late').configure({ eager: false }).attach();
      }
    }
    config.$testReset();
    config.load({
      sources: [testTool.source({ DEPLOY_ENV: 'test', GRAPHDB_MIGRATE_ON_START: 'true' }, 'env')],
    });
    GraphdbMemory.create().configure({ eager: false }).attach();
    developerWarnings.$testReset();
    const records = logger.$testCapture();
    const lines = (): typeof records =>
      records.filter((r) => r.message === 'developer warning' || r.level === 'error');
    const lifecycle = testTool.lifecycle([
      GraphdbSeedHost,
      LateSetup,
      GraphdbMigrateHost,
      GraphHost,
    ]);
    await lifecycle.start();
    try {
      // No spy: the core checked the key and wrote the line (a key it refuses comes out as an error).
      testMatch.like(lines(), [
        {
          level: 'warn',
          message: 'developer warning',
          error: { code: 'leyyo.graphdb.migrate.late.source', params: { connection: 'late' } },
        },
      ]);
    } finally {
      await lifecycle.stop();
      connections.$testReset();
      developerWarnings.$testReset();
    }
  });
});
