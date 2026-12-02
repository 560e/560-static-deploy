import assert from 'node:assert/strict';
import { test } from 'vitest';
import { batchStatus, needsExternalReconciliation, publicationFingerprint } from '../packages/deployments/src/state.ts';

test('aggregates results without discarding successful targets', () => {
  assert.equal(batchStatus([{ status: 'SUCCESS' }, { status: 'FAILED' }]), 'PARTIAL_SUCCESS');
  assert.equal(batchStatus([{ status: 'SUCCESS' }, { status: 'UNKNOWN', finishedAt: null }]), 'RUNNING');
  assert.equal(batchStatus([{ status: 'UNKNOWN', finishedAt: new Date() }]), 'FAILED');
});

test('retries an ambiguous write through reconciliation', () => {
  assert.equal(needsExternalReconciliation({ writeStarted: true, remoteDeploymentId: null }), true);
  assert.equal(needsExternalReconciliation({ writeStarted: false, remoteDeploymentId: 'external-id' }), true);
  assert.equal(needsExternalReconciliation({ writeStarted: false, remoteDeploymentId: null }), false);
});

test('deployment fingerprints are order independent across selected targets', () => {
  assert.equal(publicationFingerprint('v1', ['ab', 'cd'], 'PRODUCTION'), publicationFingerprint('v1', ['cd', 'ab'], 'PRODUCTION'));
  assert.notEqual(publicationFingerprint('v1', ['ab'], 'PRODUCTION'), publicationFingerprint('v1', ['ab'], 'PREVIEW'));
});
