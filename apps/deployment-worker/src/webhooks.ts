import { createHmac, randomUUID } from 'node:crypto';
import type { PrismaClient } from '@560/database';
import { loadCipher, publicHttps, publicUrl, type Sealed } from '@560/security';

export async function deliverWebhooks(db: PrismaClient) {
  const now = new Date();
  const pending = await db.webhookDelivery.findMany({
    where: { finishedAt: null, nextRunAt: { lte: now }, OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
    orderBy: { nextRunAt: 'asc' },
    include: { endpoint: true },
    take: 10,
  });
  for (const item of pending) {
    const leaseToken = randomUUID();
    const result = await db.webhookDelivery.updateMany({
      where: { id: item.id, finishedAt: null, OR: [{ leaseUntil: null }, { leaseUntil: { lte: new Date() } }] },
      data: { leaseToken, leaseUntil: new Date(Date.now() + 30000), attempts: { increment: 1 } },
    });
    if (!result.count) continue;
    let successful = false;
    try {
      if (item.endpoint.enabled) {
        const deployment = await db.deployment.findUniqueOrThrow({
          where: { id: item.deploymentId },
          select: { id: true, projectId: true, targetId: true, versionId: true, status: true, url: true, verifiedAt: true },
        });
        const url = publicUrl(item.endpoint.url);
        const body = Buffer.from(JSON.stringify({ id: item.id, event: item.event, deployment }));
        const secret = loadCipher().open(item.endpoint.secret as unknown as Sealed, 'webhook:' + item.endpointId);
        const timestamp = String(Math.floor(Date.now() / 1000));
        const signature = createHmac('sha256', secret).update(timestamp + '.').update(body).digest('hex');
        const response = await publicHttps(url, {
          method: 'POST', body, maxBytes: 16384,
          headers: {
            'Content-Type': 'application/json', 'Content-Length': body.length, 'X-560-Delivery': item.id,
            'X-560-Timestamp': timestamp, 'X-560-Signature': 'sha256=' + signature,
          },
        });
        successful = response.status >= 200 && response.status < 300;
      }
    } catch {
      successful = false;
    }
    const exhausted = item.attempts + 1 >= 6 || !item.endpoint.enabled;
    await db.webhookDelivery.updateMany({
      where: { id: item.id, leaseToken },
      data: {
        status: successful ? 'SUCCESS' : exhausted ? 'FAILED' : 'PENDING',
        finishedAt: successful || exhausted ? new Date() : null,
        nextRunAt: new Date(Date.now() + Math.min(3600, 15 * 2 ** item.attempts) * 1000),
        leaseToken: null, leaseUntil: null,
      },
    });
  }
}
