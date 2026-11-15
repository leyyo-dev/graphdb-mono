import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { MetricsService } from '@leyyo/app-infra';
import { graphdbMetrics, graphs } from '@leyyo/graphdb';
import { FakeDatabase, fakeLibraryError } from './fake.ts';

afterEach(() => {
  graphdbMetrics.$testReset();
  graphs.$testReset();
  config.$testReset();
});

describe('[7.1] metrics', () => {
  test('[7.1.1] operations are counted by result and timed, labelled by connection and op', async () => {
    config.load({ sources: [testTool.source()] });
    const service = new MetricsService();
    graphdbMetrics.attach(service);
    graphdbMetrics.attach(service);
    const db = FakeDatabase.create('main').configure({ url: 'fake://' }).attach();
    await db.connect();
    await db.execute('MATCH (p:Person {id: $id}) RETURN p', { id: 'node-42' });
    db.native.next = fakeLibraryError('constraint', 'exists', 'person_id');
    await assert.rejects(db.execute('CREATE (p:Person {id: $id})', { id: 'node-42' }));
    db.native.next = fakeLibraryError('other', 'broken');
    await assert.rejects(db.execute('MATCH (n:Broken) RETURN n'));
    await db.ping();
    const text = await service.render();
    assert.ok(
      text.includes('graphdb_operations_total{connection="main",op="connect",result="ok"} 1'),
    );
    assert.ok(
      text.includes('graphdb_operations_total{connection="main",op="execute",result="ok"} 1'),
    );
    assert.ok(
      text.includes('graphdb_operations_total{connection="main",op="execute",result="conflict"} 1'),
    );
    assert.ok(
      text.includes('graphdb_operations_total{connection="main",op="execute",result="error"} 1'),
    );
    assert.ok(text.includes('graphdb_operations_total{connection="main",op="ping",result="ok"} 1'));
    assert.ok(
      text.includes('graphdb_operation_duration_seconds_count{connection="main",op="execute"} 3'),
    );
    // Never the query, its parameters, node ids or graph labels (inf.4.3).
    assert.ok(!text.includes('MATCH'));
    assert.ok(!text.includes('Person'));
    assert.ok(!text.includes('node-42'));
    await db.close();
  });
});
