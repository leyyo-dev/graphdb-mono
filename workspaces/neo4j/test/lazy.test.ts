import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, testResets } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { GraphHost, graphs } from '@leyyo/graphdb';

/** Whether neo4j-driver was loaded, and how many drivers it made. */
const library = vi.hoisted(() => ({ isLoaded: false, drivers: 0 }));

// A stand-in of neo4j-driver that tells when it is loaded; no server is needed.
vi.mock('neo4j-driver', () => {
  library.isLoaded = true;
  const neo4j = {
    auth: { basic: (user: string, password: string) => ({ user, password }) },
    driver: () => {
      library.drivers += 1;
      return {
        verifyConnectivity: () => Promise.resolve({}),
        close: () => Promise.resolve(),
      };
    },
  };
  return { default: neo4j };
});

afterEach(async () => {
  connections.$testReset();
  graphs.$testReset();
  config.$testReset();
  await testResets.$testRun();
});

describe('a Neo4j connection opened on its first call', () => {
  test('[graphdb-t166] the main entry and the start load no library, the open does; GRAPHDB_NEO4J_EAGER opens at start; neo4j comes from /sdk', async () => {
    const { GRAPHDB_NEO4J_CONFIG, GraphdbNeo4j } = await import('@leyyo/graphdb-neo4j');
    assert.equal(library.isLoaded, false);
    config.load({ sources: [testTool.source({ GRAPHDB_NEO4J_URL: 'neo4j://localhost:7687' })] });
    const lazy = GraphdbNeo4j.create().configure(GRAPHDB_NEO4J_CONFIG).attach();
    const host = new GraphHost();
    await host.connect();
    assert.equal(library.isLoaded, false);
    assert.equal(lazy.isConnected, false);
    await lazy.connect();
    assert.equal(library.isLoaded, true);
    assert.equal(library.drivers, 1);
    await host.close();
    connections.$testReset();
    graphs.$testReset();
    config.$testReset();
    config.load({
      sources: [
        testTool.source({
          GRAPHDB_NEO4J_URL: 'neo4j://localhost:7687',
          GRAPHDB_NEO4J_EAGER: 'true',
        }),
      ],
    });
    const eager = GraphdbNeo4j.create().configure(GRAPHDB_NEO4J_CONFIG).attach();
    const again = new GraphHost();
    await again.connect();
    assert.equal(eager.$leyyo.isEager(), true);
    assert.equal(eager.isConnected, true);
    assert.equal(library.drivers, 2);
    await again.close();
    const sdk = await import('@leyyo/graphdb-neo4j/sdk');
    assert.equal(typeof sdk.neo4j.driver, 'function');
  });
});
