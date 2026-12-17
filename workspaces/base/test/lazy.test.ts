import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, DeveloperError, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { GraphHost, graphs } from '@leyyo/graphdb';
import { GraphdbMemory } from '@leyyo/graphdb/testing';
import { FakeDatabase } from './fake.ts';

afterEach(async () => {
  connections.$testReset();
  graphs.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

describe('a connection opened on its first call', () => {
  test('[graphdb-t164] the options of a connection that opens later are read and checked at start', async () => {
    config.load({ sources: [testTool.source()] });
    // The options are read at start, also for a connection that opens later.
    FakeDatabase.create('wrong').configure({ url: 'fake://', queryTimeoutMs: -1 }).attach();
    const wrong = await testTool.rejectionOf(new GraphHost().connect());
    assert.ok(wrong instanceof DeveloperError);
    assert.throws(
      () => {
        throw wrong;
      },
      testMatch.error({ code: 'leyyo.graphdb.invalid-option' }),
    );
    assert.equal(graphs.get('wrong').isConnected, false);
  });

  test('[graphdb-t165] eager, the memory default and GRAPHDB_EAGER decide what opens at start; the area key wins; a lazy memory graph opens on its ping', async () => {
    config.load({ sources: [testTool.source()] });
    const eager = FakeDatabase.create('eager').configure({ url: 'fake://', eager: true }).attach();
    const memory = GraphdbMemory.create('memory').configure({}).attach();
    const quiet = GraphdbMemory.create('quiet').configure({ eager: false }).attach();
    const host = new GraphHost();
    await host.connect();
    assert.equal(eager.isConnected, true);
    assert.equal(memory.isConnected, true);
    assert.ok(memory.native.findNodes({}).length === 0);
    assert.equal(quiet.isConnected, false);
    assert.throws(() => quiet.native, testMatch.error({ code: 'leyyo.graphdb.not-open' }));
    await quiet.ping();
    assert.equal(quiet.isConnected, true);
    await host.close();
    connections.$testReset();
    graphs.$testReset();
    config.$testReset();
    // GRAPHDB_EAGER=false wins over eager and the memory default ...
    config.load({ sources: [testTool.source({ GRAPHDB_EAGER: 'false' })] });
    const forced = FakeDatabase.create('forced')
      .configure({ url: 'fake://', eager: true })
      .attach();
    const plain = GraphdbMemory.create('plain').configure({}).attach();
    const off = new GraphHost();
    await off.connect();
    assert.equal(forced.isConnected, false);
    assert.equal(plain.isConnected, false);
    await off.close();
    connections.$testReset();
    graphs.$testReset();
    config.$testReset();
    // ... and GRAPHDB_EAGER=true over a connection's own `eager: false`.
    config.load({ sources: [testTool.source({ GRAPHDB_EAGER: 'true' })] });
    const kept = FakeDatabase.create('kept').configure({ url: 'fake://', eager: false }).attach();
    const on = new GraphHost();
    await on.connect();
    assert.equal(kept.isConnected, true);
    await on.close();
  });
});
