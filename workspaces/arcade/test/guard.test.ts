import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/graphdb-arcade', () => import('@leyyo/graphdb-arcade'));
