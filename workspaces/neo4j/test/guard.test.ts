import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/graphdb-neo4j', () => import('@leyyo/graphdb-neo4j'));
