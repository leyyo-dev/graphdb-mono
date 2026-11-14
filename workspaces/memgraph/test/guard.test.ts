import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/graphdb-memgraph', () => import('@leyyo/graphdb-memgraph'));
