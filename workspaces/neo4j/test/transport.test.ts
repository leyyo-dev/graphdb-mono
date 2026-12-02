import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { graphs } from '@leyyo/graphdb';
import { GraphdbNeo4j } from '@leyyo/graphdb-neo4j';
import { GRAPHDB_NEO4J_CONFIG } from '@leyyo/graphdb-neo4j';

afterEach(() => {
  graphs.$testReset();
  config.$testReset();
  transportPolicy.$testReset();
});

/** Loads a config of `environment` with `env`. */
function load(environment: string, env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...env })] });
}

/** The error code of attaching a connection named `name` with `options` and `native`. */
function refusalOf(options: object, native?: object, name = 'main'): string | undefined {
  return testTool.codeOf(() => {
    const setup = GraphdbNeo4j.create(name).configure(options as never);
    (native === undefined ? setup : setup.native(native)).attach();
  });
}

describe('transport policy (common-1660)', () => {
  test('[graphdb-t180] off loopback no TLS or an unchecked certificate is refused at attach in production; the defaults go', () => {
    load('production');
    for (const [options, native] of [
      [{ url: 'neo4j://graph.internal:7687', user: 'u', password: 'p' }, { encrypted: false }],
      [{ url: 'neo4j+ssc://graph.internal:7687' }, undefined],
      [{ url: 'bolt://graph.internal:7687' }, { encrypted: true, trust: 'TRUST_ALL_CERTIFICATES' }],
    ] as const) {
      assert.equal(
        refusalOf(options, native),
        'leyyo.core.transport.refused',
        JSON.stringify(options),
      );
      graphs.$testReset();
    }
    assert.equal(
      refusalOf(
        { url: 'neo4j://graph.internal:7687', user: 'u', password: 'p' },
        undefined,
        'default',
      ),
      undefined,
    );
    assert.equal(
      refusalOf({ url: 'neo4j+s://graph.internal:7687' }, undefined, 'scheme'),
      undefined,
    );
    assert.equal(
      refusalOf(
        { url: 'bolt://graph.internal:7687' },
        {
          trustedCertificates: ['/etc/ssl/certs/db-ca.pem'],
          trust: 'TRUST_CUSTOM_CA_SIGNED_CERTIFICATES',
        },
        'own-ca',
      ),
      undefined,
    );
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[graphdb-t181] an exception with a reason is accepted in production, from the options or GRAPHDB_NEO4J_INSECURE_REASON', () => {
    load('production', {
      GRAPHDB_NEO4J_URL: 'bolt://graph.internal:7687',
      GRAPHDB_NEO4J_INSECURE_REASON: 'mTLS by the mesh',
    });
    GraphdbNeo4j.create()
      .configure(GRAPHDB_NEO4J_CONFIG)
      .native({ encrypted: false })
      .attach()
      .$leyyo.options();
    assert.equal(
      refusalOf(
        { url: 'bolt://graph.internal:7687', insecure: { reason: 'a closed network' } },
        { encrypted: false },
        'other',
      ),
      undefined,
    );
    testMatch.like(transportPolicy.exceptions(), [
      { kind: 'neo4j', name: 'main', tls: 'none', reason: 'mTLS by the mesh' },
      { kind: 'neo4j', name: 'other', tls: 'none', reason: 'a closed network' },
    ]);
    assert.equal(
      refusalOf(
        { url: 'bolt://graph.internal:7687', insecure: { reason: '' } },
        { encrypted: false },
        'blank',
      ),
      'leyyo.core.transport.no-reason',
    );
  });

  test('[graphdb-t182] on loopback nothing changes: no TLS setting is refused or listed', () => {
    load('production');
    assert.equal(
      refusalOf(
        { url: 'bolt://127.0.0.1:7687', user: 'u', password: 'p' },
        { encrypted: false },
        'off',
      ),
      undefined,
    );
    assert.equal(refusalOf({ url: 'neo4j://localhost:7687' }, undefined, 'default'), undefined);
    testMatch.same(transportPolicy.exceptions(), []);
  });
});
