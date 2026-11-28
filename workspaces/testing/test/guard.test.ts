import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/graphdb-testing', () => import('@leyyo/graphdb-testing'));
