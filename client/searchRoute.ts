import type { SearchHit } from '../shared/model'

/**
 * Which detail screen a search hit opens. Search returns a record's type and
 * id, so the click lands on that record — a fabric on its detail screen, a
 * pattern on the pattern detail, rather than the list tab it came from.
 */
const ROUTE_NAME_FOR_TYPE: Record<SearchHit['type'], string> = {
  fabric: 'fabric',
  pattern: 'patterns',
  thread: 'thread',
  tool: 'tool',
  notion: 'notion',
  project: 'projects',
}

export function routeForSearchHit(hit: Pick<SearchHit, 'type' | 'id'>): { name: string; id: string } {
  return { name: ROUTE_NAME_FOR_TYPE[hit.type], id: hit.id }
}
