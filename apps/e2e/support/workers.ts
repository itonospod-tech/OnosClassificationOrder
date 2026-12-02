/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Fulfillment workers and the second factory, shared by every spec.
 *
 * The API keeps ONE active Fulfillment user per (factory, stage) (index `unique_factory_fulfillment_stage`), so
 * specs must not seed their own worker for a pair another spec already holds — that is the E11000 seen when
 * the core-* specs ran in one pass. One email per pair (`e2e.ffm.<factory>.<stage>@test.local`), created on
 * first use, reused afterwards (token cached per process).
 */
import { login, must } from './api';
import { db, newId } from './db';
import { bcrypt } from './deps';
import { PASSWORD } from './env';
import { factoryId } from './seed';

export const STAGES = ['print', 'press', 'qc-post-press', 'sew-in', 'sew-out', 'pack'] as const;
export type Stage = (typeof STAGES)[number];

export const OTHER_FACTORY = { name: '[E2E] Second factory', shortName: 'E2EB' };

let otherFactoryCache: string | undefined;
/** A second factory (created through `POST /factories` on first use). */
export async function otherFactoryId(): Promise<string> {
  if (otherFactoryCache) return otherFactoryCache;
  const d = await db();
  if (!(await d.collection('factories').findOne({ shortName: OTHER_FACTORY.shortName }))) {
    await must('admin', 'POST', '/factories', { ...OTHER_FACTORY, isActive: true });
  }
  const f = await d.collection('factories').findOne({ shortName: OTHER_FACTORY.shortName });
  if (!f) throw new Error('second factory not created');
  otherFactoryCache = String(f._id);
  return otherFactoryCache;
}

export interface Worker {
  _id: string;
  email: string;
  token: string;
}
const cache = new Map<string, Promise<Worker>>();

/** The Fulfillment user of (factory, stage), seeded like global-setup seeds its accounts (role by name, bcrypt password, status '1'). */
export function worker(stage: Stage, factory: 'e2e' | 'other' = 'e2e'): Promise<Worker> {
  const key = `${factory}:${stage}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = createWorker(stage, factory);
    hit.catch(() => cache.delete(key));
    cache.set(key, hit);
  }
  return hit;
}

async function createWorker(stage: Stage, factory: 'e2e' | 'other'): Promise<Worker> {
  const d = await db();
  const fid = factory === 'e2e' ? await factoryId() : await otherFactoryId();
  const role = await d.collection('roles').findOne({ name: 'Fulfillment' });
  if (!role) throw new Error('role Fulfillment not seeded by the API');
  const email = `e2e.ffm.${factory}.${stage}@test.local`;
  await d.collection('users').updateOne(
    { email },
    {
      $setOnInsert: { _id: newId(), createdAt: new Date(), userCode: newId(8) },
      $set: {
        email,
        fullName: `[E2E] FFM ${factory} ${stage}`,
        password: bcrypt.hashSync(PASSWORD, 10),
        roleId: String(role._id),
        status: '1',
        factoryId: fid,
        fulfillmentStage: stage,
        updatedAt: new Date(),
      },
    },
    { upsert: true },
  );
  const u: any = await d.collection('users').findOne({ email });
  return { _id: String(u._id), email, token: await login(email) };
}
