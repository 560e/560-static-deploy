import { createHash } from 'node:crypto';

export function publicationFingerprint(version: string, targets: string[], mode: string) {
  return createHash('sha256').update(JSON.stringify([version, [...new Set(targets)].sort(), mode])).digest('hex');
}

export function batchStatus(deployments: { status: string; finishedAt?: Date | null }[]) {
  if (deployments.every(item => item.status === 'QUEUED')) return 'PENDING';
  if (deployments.some(item => !['SUCCESS', 'FAILED', 'CANCELED'].includes(item.status) && !item.finishedAt)) return 'RUNNING';
  const count = deployments.filter(item => item.status === 'SUCCESS').length;
  return count === deployments.length ? 'SUCCESS' : count > 0 ? 'PARTIAL_SUCCESS' : 'FAILED';
}

export function needsExternalReconciliation(job: { writeStarted: boolean; remoteDeploymentId: string | null }) {
  return job.writeStarted || job.remoteDeploymentId !== null;
}
