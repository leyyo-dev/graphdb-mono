import { afterEach, describe, expect, it } from 'vitest';
import { config } from '@leyyo/core';
import { MetricsService } from '@leyyo/app-infra';
import { graphdbMetrics, graphs } from '@leyyo/graphdb';
import { FakeDatabase, FakeLibraryError } from './fake.ts';

afterEach(() => {
  graphdbMetrics.$testReset();
  graphs.$testReset();
  config.$testReset();
});

describe('[7.1] metrics', () => {
  it('[7.1.1] operations are counted by result and timed, labelled by connection and op', async () => {
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const service = new MetricsService();
    graphdbMetrics.attach(service);
    graphdbMetrics.attach(service);
    const db = FakeDatabase.create('main').configure({ url: 'fake://' }).attach();
    await db.connect();
    await db.execute('MATCH (p:Person {id: $id}) RETURN p', { id: 'node-42' });
    db.native.next = new FakeLibraryError('constraint', 'exists', 'person_id');
    await expect(db.execute('CREATE (p:Person {id: $id})', { id: 'node-42' })).rejects.toThrow();
    db.native.next = new FakeLibraryError('other', 'broken');
    await expect(db.execute('MATCH (n:Broken) RETURN n')).rejects.toThrow();
    await db.ping();
    const text = await service.render();
    expect(text).toContain(
      'graphdb_operations_total{connection="main",op="connect",result="ok"} 1',
    );
    expect(text).toContain(
      'graphdb_operations_total{connection="main",op="execute",result="ok"} 1',
    );
    expect(text).toContain(
      'graphdb_operations_total{connection="main",op="execute",result="conflict"} 1',
    );
    expect(text).toContain(
      'graphdb_operations_total{connection="main",op="execute",result="error"} 1',
    );
    expect(text).toContain('graphdb_operations_total{connection="main",op="ping",result="ok"} 1');
    expect(text).toContain(
      'graphdb_operation_duration_seconds_count{connection="main",op="execute"} 3',
    );
    // Never the query, its parameters, node ids or graph labels (inf.4.3).
    expect(text).not.toContain('MATCH');
    expect(text).not.toContain('Person');
    expect(text).not.toContain('node-42');
    await db.close();
  });

  it('[7.1.2] nothing is measured before the metrics are attached', async () => {
    const db = FakeDatabase.create('quiet').configure({ url: 'fake://' }).attach();
    await db.connect();
    await db.ping();
    config.load({ sources: [{ name: 'test', keys: () => [], get: () => undefined }] });
    const service = new MetricsService();
    graphdbMetrics.attach(service);
    expect(await service.render()).not.toContain('connection="quiet"');
    await db.close();
  });
});
