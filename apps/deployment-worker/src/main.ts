import { Worker } from 'bullmq';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { deploymentQueue, heartbeatKey, queueName, redisConnection, type JobData } from '@560/deployments';
import { DeploymentRunner } from './release.ts';
import { deliverWebhooks } from './webhooks.ts';

if (existsSync('.env')) loadEnvFile('.env');
const runner = new DeploymentRunner();
const connection = redisConnection();
const queue = deploymentQueue(connection);
const worker = new Worker<JobData>(queueName, job => runner.process(job.data), { connection, concurrency: 3 });
connection.on('error', () => undefined);
queue.on('error', () => undefined);
worker.on('error', () => console.error('Worker queue connection error'));
worker.on('failed', () => console.error('Worker task ended before state checkpoint'));

let ticking = false;
let closing = false;
let nextRecovery = 0;
async function tick() {
  if (ticking || closing || connection.status !== 'ready') return;
  ticking = true;
  try {
    await connection.set(heartbeatKey, String(Date.now()), 'EX', 30);
    if (nextRecovery < Date.now()) {
      await runner.recover();
      await runner.cleanupUploads();
      nextRecovery = Date.now() + 30000;
    }
    const pending = await runner.db.deploymentOutbox.findMany({
      where: { sentAt: null, dueAt: { lte: new Date() } },
      orderBy: { dueAt: 'asc' }, take: 100,
    });
    for (const entry of pending) {
      const job = { deploymentId: entry.deploymentId, generation: entry.generation };
      await queue.add('publish', job, { jobId: [entry.deploymentId, entry.generation].join('-') });
      await runner.db.deploymentOutbox.updateMany({
        where: { deploymentId: entry.deploymentId, generation: entry.generation, sentAt: null },
        data: { sentAt: new Date() },
      });
    }
  } catch {
    console.error('Worker could not dispatch due releases');
  } finally {
    ticking = false;
  }
}

const timer = setInterval(() => void tick(), 1000);
let sending = false;
const webhookTimer = setInterval(async () => {
  if (sending || closing) return;
  sending = true;
  try { await deliverWebhooks(runner.db); }
  catch { console.error('Worker could not deliver webhooks'); }
  finally { sending = false; }
}, 7000);

async function stop() {
  if (closing) return;
  closing = true;
  clearInterval(timer);
  clearInterval(webhookTimer);
  await worker.close();
  await queue.close();
  connection.disconnect();
  await runner.db.$disconnect();
}
process.once('SIGINT', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });
console.log('560 deployment worker started');
