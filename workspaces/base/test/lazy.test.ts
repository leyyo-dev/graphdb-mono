import { afterEach, describe, test, vi } from 'vitest';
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
  test('[graphdb-t164] stays idle at start (UP in its health check without a ping while optional; a required one is opened by its check), opens on its first call once for concurrent calls; a wrong config still stops the start', async () => {
    const infra = testTool.infra();
    config.load({ sources: [testTool.source()] });
    const lazy = FakeDatabase.create('lazy').configure({ url: 'fake://' }).optional().attach();
    const needed = FakeDatabase.create('needed').configure({ url: 'fake://' }).attach();
    let release: () => void = () => undefined;
    lazy.openGate = new Promise((resolve) => {
      release = resolve;
    });
    const host = new GraphHost();
    await host.connect();
    try {
      assert.equal(lazy.direction, 'outbound');
      assert.equal(lazy.$leyyo.isEager(), false);
      assert.equal(lazy.isConnected, false);
      assert.equal(lazy.opened.length, 0);
      assert.equal(connections.find('graphdb', 'lazy')?.isIdle, true);
      assert.throws(() => lazy.native, testMatch.error({ code: 'leyyo.graphdb.not-open' }));
      // The health check of an idle optional connection is UP and opens nothing.
      const check = infra.checks.get('graphdb-lazy');
      assert.notEqual(check, undefined);
      const ping = vi.spyOn(lazy, 'ping');
      testMatch.like(await check?.check(new AbortController().signal), {
        status: 'UP',
        details: { connection: 'idle' },
      });
      assert.equal(ping.mock.calls.length, 0);
      assert.equal(lazy.opened.length, 0);
      // Two first calls at once share one open.
      const first = lazy.execute('RETURN 1');
      const second = lazy.getRecord('key');
      release();
      testMatch.same(await Promise.all([first, second]), [{ rows: [] }, undefined]);
      assert.equal(lazy.opened.length, 1);
      assert.equal(lazy.isConnected, true);
      assert.equal(connections.find('graphdb', 'lazy')?.isIdle, false);
      // Opened, the check runs the ping.
      await check?.check(new AbortController().signal);
      assert.equal(ping.mock.calls.length, 1);
      // A required connection left idle is opened by its check, so a server that is down reads
      // DOWN before the first call.
      assert.equal(needed.opened.length, 0);
      const neededCheck = infra.checks.get('graphdb-needed');
      assert.ok(neededCheck !== undefined);
      // The check resolves (UP) with what the ping gives, nothing.
      assert.equal(await neededCheck.check(new AbortController().signal), undefined);
      assert.equal(needed.opened.length, 1);
      assert.equal(needed.isConnected, true);
    } finally {
      await host.close();
    }
    connections.$testReset();
    graphs.$testReset();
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
