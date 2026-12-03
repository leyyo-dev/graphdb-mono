import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Config, config, connections, Field, testResets, type HookSet } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  GraphdbConnectionScopeItems,
  GraphdbSetup,
  GraphHost,
  graphs,
  type GraphdbConnectionScope,
  type GraphdbHook,
  type GraphdbSettings,
} from '@leyyo/graphdb';
import { GraphdbMemory, type GraphdbMemoryOptions } from '@leyyo/graphdb/testing';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

afterEach(async () => {
  connections.$testReset();
  graphs.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

@Config('graphdb.test.ScopedMemoryConfig', { prefix: 'GRAPHDB_SCOPED_MEMORY', onDemand: true })
class ScopedMemoryConfig implements GraphdbMemoryOptions {
  @Field('boolean')
  eager!: boolean;
}

/**
 * A memory graph with a config whose options ask for a client per request, as a driver that turns
 * its config's values (`toOptions`) might.
 */
class ScopedMemory extends GraphdbMemory {
  static scoped(
    name?: string,
  ): GraphdbSetup<ScopedMemory, GraphdbMemoryOptions, ScopedMemoryConfig> {
    return new GraphdbSetup<ScopedMemory, GraphdbMemoryOptions, ScopedMemoryConfig>(
      name,
      (settings, n, _native, hooks) => new ScopedMemory(n, settings, hooks),
      ScopedMemoryConfig,
    );
  }

  protected constructor(
    name: string,
    settings: GraphdbSettings<GraphdbMemoryOptions, ScopedMemoryConfig>,
    hooks: HookSet<GraphdbHook> | undefined,
  ) {
    super(name, settings, hooks);
  }

  protected override toOptions(values: GraphdbMemoryOptions): GraphdbMemoryOptions {
    return { eager: values.eager, connectionScope: 'request' };
  }
}

/** A memory graph that opens a client per request, as an edge driver would. */
class EdgeMemory extends GraphdbMemory {
  static edge(name?: string): GraphdbSetup<EdgeMemory, GraphdbMemoryOptions> {
    return new GraphdbSetup<EdgeMemory, GraphdbMemoryOptions>(
      name,
      (settings, n, _native, hooks) => new EdgeMemory(n, settings, hooks),
      undefined,
    );
  }

  protected override get connectionScopes(): readonly GraphdbConnectionScope[] {
    return ['process', 'request'];
  }
}

describe('connection scope', () => {
  test('[graphdb-t169] a connection runs for the process; a driver without request refuses it at attach, or at start from a config; the lazy open stays', async () => {
    config.load({ sources: [testTool.source()] });
    const main = GraphdbMemory.create('main').configure({}).attach();
    const given = GraphdbMemory.create('given')
      .configure({ connectionScope: 'process', eager: false })
      .attach();
    assert.equal(main.connectionScope, 'process');
    assert.equal(given.connectionScope, 'process');
    // The scope does not change when a connection opens (dsr.3.8): read at start, opened on use.
    const host = new GraphHost();
    await host.connect();
    assert.equal(main.isConnected, true);
    assert.equal(given.isConnected, false);
    await given.ping();
    assert.equal(given.isConnected, true);
    await host.close();
    assert.equal(
      testTool.codeOf(() =>
        GraphdbMemory.create('edge').configure({ connectionScope: 'request' }).attach(),
      ),
      'leyyo.graphdb.unsupported-scope',
    );

    connections.$testReset();
    graphs.$testReset();
    config.$testReset();
    ScopedMemory.scoped().configure(ScopedMemoryConfig).attach();
    config.load({ sources: [testTool.source({ GRAPHDB_SCOPED_MEMORY_EAGER: 'false' })] });
    assert.equal(
      await testTool.rejectionCodeOf(new GraphHost().connect()),
      'leyyo.graphdb.unsupported-scope',
    );
  });

  test('[graphdb-t170] a driver that runs per request takes the request scope; every scope has a text', async () => {
    config.load({ sources: [testTool.source()] });
    const edge = EdgeMemory.edge('edge').configure({ connectionScope: 'request' }).attach();
    assert.equal(edge.connectionScope, 'request');
    const host = new GraphHost();
    await host.connect();
    assert.equal(edge.isConnected, false);
    await edge.ping();
    assert.equal(edge.isConnected, true);
    await host.close();

    // Never eager with the request scope, not even on a driver that is by default: `eager: true`
    // is refused at attach, `GRAPHDB_EAGER` at start.
    assert.equal(
      testTool.codeOf(() =>
        EdgeMemory.edge('eager').configure({ connectionScope: 'request', eager: true }).attach(),
      ),
      'leyyo.graphdb.eager-request',
    );
    connections.$testReset();
    graphs.$testReset();
    config.$testReset();
    EdgeMemory.edge('edge').configure({ connectionScope: 'request' }).attach();
    config.load({ sources: [testTool.source({ GRAPHDB_EAGER: 'true' }, 'env')] });
    assert.equal(
      await testTool.rejectionCodeOf(new GraphHost().connect()),
      'leyyo.graphdb.eager-request',
    );

    const texts = (en as Record<string, Record<string, string> | undefined>)[
      'leyyo.graphdb.GraphdbConnectionScope'
    ];
    testMatch.same(Object.keys(texts ?? {}).sort(), [...GraphdbConnectionScopeItems].sort());
  });
});
