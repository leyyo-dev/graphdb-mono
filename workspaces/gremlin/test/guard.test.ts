import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/graphdb-gremlin', () => import('@leyyo/graphdb-gremlin'));
