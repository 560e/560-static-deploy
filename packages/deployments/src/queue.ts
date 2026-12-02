import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const queueName = 'deploy560-releases';
export const heartbeatKey = 'deploy560:worker:heartbeat';
export type JobData = { deploymentId: string; generation: number };

export function redisConnection(url = process.env.REDIS_URL) {
  if (!url) throw new Error('REDIS_URL is required');
  return new Redis(url, { maxRetriesPerRequest: null, enableReadyCheck: true });
}

export function deploymentQueue(connection: Redis) {
  return new Queue<JobData>(queueName, {
    connection,
    defaultJobOptions: { removeOnComplete: { age: 3600, count: 5000 }, removeOnFail: { age: 86400, count: 10000 } },
  });
}
