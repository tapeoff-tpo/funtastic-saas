import { Queue } from 'bullmq'
import { and, eq, inArray } from 'drizzle-orm'
import { getConnection } from './connection'
import { db } from '@/lib/db'
import { marketplaceConnections, jobLogs, shipments } from '@/lib/db/schema'
import { isEligibleForAutoSchedule } from '@/lib/marketplace/connection-state'
import type { InvoiceUploadJobData } from '@/lib/shipping/types'
import type { ScrapeJobData } from '@/scrapers/types'

/** Job data shape for order collection jobs */
export interface OrderCollectionJobData {
  marketplaceId: string
  connectionId: string
  userId: string
  manualLookbackDays?: number
  manualDateFrom?: string
  manualDateTo?: string
  /** Pre-created job_logs row ID (for manual collection via API route) */
  jobLogId?: string
  jobType?: string
}

// ─── Lazy Queue instances (created on first use so env vars are ready) ───

let _orderQueue: Queue<OrderCollectionJobData> | null = null
let _invoiceQueue: Queue<InvoiceUploadJobData> | null = null
let _scrapeQueue: Queue<ScrapeJobData> | null = null

export function getMarketplaceScrapeQueue(): Queue<ScrapeJobData> {
  if (!_scrapeQueue) {
    _scrapeQueue = new Queue('marketplace-scrape', { connection: getConnection() })
  }
  return _scrapeQueue
}

export function getOrderCollectionQueue(): Queue<OrderCollectionJobData> {
  if (!_orderQueue) {
    _orderQueue = new Queue('order-collection', { connection: getConnection() })
  }
  return _orderQueue
}

function getInvoiceUploadQueue(): Queue<InvoiceUploadJobData> {
  if (!_invoiceQueue) {
    _invoiceQueue = new Queue('invoice-upload', { connection: getConnection() })
  }
  return _invoiceQueue
}

/**
 * Schedule repeating order collection for a single marketplace connection.
 */
export async function scheduleOrderCollection(
  marketplaceId: string,
  connectionId: string,
  userId: string
): Promise<void> {
  await getOrderCollectionQueue().add(
    `collect-${marketplaceId}`,
    { marketplaceId, connectionId, userId },
    {
      repeat: { every: 5 * 60 * 1000 },
      jobId: `collect-${connectionId}`,
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 50 },
    }
  )
}

/**
 * Schedule order collection for all active marketplace connections.
 * Called on worker startup to ensure all connections have active schedules.
 */
export async function scheduleAllCollections(): Promise<void> {
  const candidateConnections = await db
    .select({
      id: marketplaceConnections.id,
      marketplaceId: marketplaceConnections.marketplaceId,
      userId: marketplaceConnections.userId,
      status: marketplaceConnections.status,
      isManual: marketplaceConnections.isManual,
      metadata: marketplaceConnections.metadata,
    })
    .from(marketplaceConnections)
    .where(
      and(
        eq(marketplaceConnections.status, 'connected'),
        eq(marketplaceConnections.isManual, false),
      ),
    )

  const activeConnections = candidateConnections.filter((conn) =>
    isEligibleForAutoSchedule(conn),
  )

  for (const conn of activeConnections) {
    await scheduleOrderCollection(conn.marketplaceId, conn.id, conn.userId)
  }

  console.log(
    `[Queue] Scheduled order collection for ${activeConnections.length} active connections`
  )
}

/**
 * Add a one-off manual order collection job to the queue.
 * Called from the API route — the actual collection runs on the worker process.
 */
export async function queueManualCollection(
  data: OrderCollectionJobData & { jobLogId: string }
): Promise<string> {
  const job = await getOrderCollectionQueue().add(
    `manual-${data.marketplaceId}-${Date.now()}`,
    { ...data, jobType: 'manual-order-collection' },
    {
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 50 },
    }
  )
  return job.id ?? data.jobLogId
}

/**
 * Cancel manual collection jobs.
 *
 * Waiting jobs are removed from the queue. Already-running jobs cannot be
 * interrupted safely from the API process, but their job log is terminalized so
 * the UI and collection lock are released immediately.
 */
export async function cancelManualJobs(jobLogIds: string[]): Promise<{
  cancelled: string[]
  alreadyRunning: string[]
}> {
  const queues = [getOrderCollectionQueue(), getMarketplaceScrapeQueue()]
  const removedFromQueue: string[] = []
  const alreadyRunning: string[] = []

  // Get waiting jobs and match by jobLogId in data. Running scraper jobs
  // cannot be force-stopped safely here, but queued RPA jobs can be removed.
  for (const queue of queues) {
    const waitingJobs = await queue.getJobs(['waiting', 'delayed'])

    for (const job of waitingJobs) {
      if (job.data.jobLogId && jobLogIds.includes(job.data.jobLogId)) {
        await job.remove()
        removedFromQueue.push(job.data.jobLogId)
      }
    }
  }

  const activeRows = await db
    .select({ id: jobLogs.id })
    .from(jobLogs)
    .where(and(inArray(jobLogs.id, jobLogIds), inArray(jobLogs.status, ['queued', 'running'])))

  const activeIds = activeRows.map((row) => row.id)
  const removedSet = new Set(removedFromQueue)
  for (const id of activeIds) {
    if (!removedSet.has(id)) alreadyRunning.push(id)
  }

  if (activeIds.length > 0) {
    await db
      .update(jobLogs)
      .set({
        status: 'cancelled',
        completedAt: new Date(),
        progressMessage: '사용자 요청으로 강제 종료됨',
      })
      .where(inArray(jobLogs.id, activeIds))
  }

  return { cancelled: activeIds, alreadyRunning }
}

// ─── Invoice Upload Queue ────────────────────────────────────────

/**
 * Add a single invoice upload job to the queue.
 */
export async function queueInvoiceUploadJob(
  data: InvoiceUploadJobData,
): Promise<void> {
  await getInvoiceUploadQueue().add(
    `upload-${data.shipmentId}`,
    data,
    {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 200 },
    },
  )
}

/**
 * Cancel queued invoice upload jobs.
 *
 * Jobs that are already active may already be talking to an external
 * marketplace, so this only removes waiting/delayed jobs. Removed shipments are
 * returned to pending so the user can retry them later.
 */
export async function cancelInvoiceUploadJobs(
  jobLogIds: string[],
  userId: string,
): Promise<{
  cancelled: string[]
  alreadyRunning: string[]
}> {
  const queue = getInvoiceUploadQueue()
  const waitingJobs = await queue.getJobs(['waiting', 'delayed'])
  const removedJobLogIds: string[] = []
  const removedShipmentIds: string[] = []

  for (const job of waitingJobs) {
    const jobLogId = job.data.jobLogId
    if (!jobLogId || !jobLogIds.includes(jobLogId) || job.data.userId !== userId) continue

    await job.remove()
    removedJobLogIds.push(jobLogId)
    removedShipmentIds.push(job.data.shipmentId)
  }

  const activeJobs = await queue.getJobs(['active'])
  const alreadyRunning = activeJobs
    .map((job) => job.data)
    .filter((data) => data.userId === userId && !!data.jobLogId && jobLogIds.includes(data.jobLogId))
    .map((data) => data.jobLogId!)

  if (removedJobLogIds.length > 0) {
    await db
      .update(jobLogs)
      .set({
        status: 'cancelled',
        completedAt: new Date(),
        progressMessage: '사용자 요청으로 송장 송신을 취소했습니다.',
      })
      .where(inArray(jobLogs.id, removedJobLogIds))
  }

  if (removedShipmentIds.length > 0) {
    await db
      .update(shipments)
      .set({
        uploadStatus: 'pending',
        marketplaceUploadError: null,
        updatedAt: new Date(),
      })
      .where(and(
        eq(shipments.userId, userId),
        inArray(shipments.id, removedShipmentIds),
        eq(shipments.uploadStatus, 'uploading'),
      ))
  }

  return { cancelled: removedJobLogIds, alreadyRunning }
}

/**
 * Remove the repeating schedule for a disconnected marketplace.
 */
export async function removeSchedule(connectionId: string): Promise<void> {
  const queue = getOrderCollectionQueue()
  const repeatableJobs = await queue.getRepeatableJobs()
  const job = repeatableJobs.find(
    (j) => j.id === `collect-${connectionId}`
  )
  if (job) {
    await queue.removeRepeatableByKey(job.key)
    console.log(`[Queue] Removed schedule for connection ${connectionId}`)
  }
}
