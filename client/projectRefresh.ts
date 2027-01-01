import type { ProjectAllocations } from '../shared/model'

/**
 * A stable key for a project's allocation state.
 *
 * The shopping list and cost breakdown are fetched from their own endpoints and
 * re-fetch in an effect. A project reload creates a fresh object with the same
 * id and new allocations, so depending on `project.id` alone leaves both stale
 * after an allocation is added, changed or removed. This key changes whenever
 * the allocations do, and stays the same across reloads that only touch other
 * fields (such as a photo).
 */
export function allocationSignature(allocations: ProjectAllocations): string {
  return JSON.stringify([
    allocations.fabrics.map((allocation) => [allocation.cutId, allocation.lengthMmUsed]),
    allocations.threads.map((allocation) => [allocation.threadId, allocation.lengthMUsed]),
    allocations.notions.map((allocation) => [allocation.notionId, allocation.quantityUsed]),
  ])
}
