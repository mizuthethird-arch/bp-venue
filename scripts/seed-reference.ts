import { createPool, loadConfig } from '@barpraza/service-kit';
import { z } from 'zod';
import { seedVenue } from '../src/infrastructure/seed.js';

const config = loadConfig({ VENUE_ID: z.string().min(1) });
if (config.NODE_ENV === 'production') throw new Error('The seed refuses to run in production');
const pool = createPool(config);
await seedVenue(pool, config.VENUE_ID);
await pool.end();
