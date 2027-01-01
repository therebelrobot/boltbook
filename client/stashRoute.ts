import { CLOTH_ROLES } from '../shared/model'
import type { FabricRole } from '../shared/model'

export interface StashRouteFilters {
  role: FabricRole | null
  tag: string | null
  colour: string | null
}

const isClothRole = (value: string | undefined): value is FabricRole =>
  value !== undefined && (CLOTH_ROLES as readonly string[]).includes(value)

/**
 * The stash screen's filters, read from the route segments after the kind.
 * The shape is `<role>/<tag>/<colour>` with `all` for an unset role or tag, so
 * a colour always stays third. An older link with a bare tag in the first
 * segment (`#/stash/notion/jeans`) still reads as that tag.
 */
export function parseStashRoute(rest: readonly string[]): StashRouteFilters {
  const [first, second, third] = rest
  const colour = third !== undefined && third !== '' ? third : null
  if (first === 'all') {
    return {
      role: null,
      tag: second !== undefined && second !== 'all' ? second : null,
      colour,
    }
  }
  if (isClothRole(first)) {
    return {
      role: first,
      tag: second !== undefined && second !== 'all' ? second : null,
      colour,
    }
  }
  return {
    role: null,
    tag: first !== undefined && first !== 'all' ? first : null,
    colour,
  }
}

/**
 * The list query for a stash kind. A fabric's role and near-colour filter are
 * fabric questions: a thread's API `colour` is free text, so a swatch hex kept
 * in the address while switching kinds must never narrow the thread list.
 */
export function stashListQuery(kind: string, filters: StashRouteFilters): string {
  const fabric = kind === 'fabric'
  return [
    fabric && filters.role ? `role=${encodeURIComponent(filters.role)}` : null,
    filters.tag ? `tag=${encodeURIComponent(filters.tag)}` : null,
    fabric && filters.colour ? `colour=${encodeURIComponent(filters.colour)}` : null,
  ]
    .filter(Boolean)
    .join('&')
}
