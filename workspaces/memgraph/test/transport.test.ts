import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { graphs } from '@leyyo/graphdb';
import { GRAPHDB_MEMGRAPH_CONFIG, GraphdbMemgraph } from '@leyyo/graphdb-memgraph';

afterEach(() => {
  graphs.$testReset();
  config.$testReset();
  transportPolicy.$testReset();
});

describe('transport policy (common-1660)', () => {
  test('[graphdb-t183] Memgraph reports as memgraph: plain bolt:// off loopback is refused in production unless excepted; the default and loopback go', () => {
    config.load({
      sources: [
        testTool.source({
          DEPLOY_ENV: 'production',
          GRAPHDB_MEMGRAPH_URL: 'bolt+ssc://graph.internal:7687',
          GRAPHDB_MEMGRAPH_INSECURE_REASON: 'mTLS by the mesh',
        }),
      ],
    });
    assert.equal(
      testTool.codeOf(() =>
        GraphdbMemgraph.create('plain')
          .configure({ url: 'bolt://graph.internal:7687', user: 'u', password: 'p' })
          .native({ encrypted: false })
          .attach(),
      ),
      'leyyo.core.transport.refused',
    );
    GraphdbMemgraph.create('default').configure({ url: 'bolt://graph.internal:7687' }).attach();
    GraphdbMemgraph.create('local')
      .configure({ url: 'bolt://127.0.0.1:7687' })
      .native({ encrypted: false })
      .attach();
    GraphdbMemgraph.create().configure(GRAPHDB_MEMGRAPH_CONFIG).attach().$leyyo.options();
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'memgraph', name: 'main', tls: 'unverified', reason: 'mTLS by the mesh' },
    ]);
  });
});
