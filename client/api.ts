import type { AuthStatus, LocationSummary, PatternFile, Photo, TaggableType } from '../shared/model'

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

async function toApiError(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as { error?: string; message?: string }
    return new ApiError(response.status, body.error ?? 'error', body.message ?? 'Something went wrong.')
  } catch {
    return new ApiError(response.status, 'error', 'Something went wrong.')
  }
}

/**
 * The client half of the auth contract: `x-boltbook-request` on every request,
 * cookies with the request, and a typed error the screens can show.
 */
export async function api<T>(
  path: string,
  options: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown } = {},
): Promise<T> {
  const hasBody = options.body !== undefined
  const response = await fetch(path, {
    method: options.method ?? 'GET',
    credentials: 'same-origin',
    headers: { 'x-boltbook-request': '1', ...(hasBody ? { 'content-type': 'application/json' } : {}) },
    body: hasBody ? JSON.stringify(options.body) : undefined,
  })
  if (!response.ok) throw await toApiError(response)
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

export const getStatus = () => api<AuthStatus>('/api/status')
export const signIn = (passphrase: string, totpCode?: string) =>
  api<{ ok: true }>('/api/login', { method: 'POST', body: { passphrase, totpCode } })
export const claim = (setupToken: string, passphrase: string) =>
  api<{ ok: true }>('/api/setup', { method: 'POST', body: { setupToken, passphrase } })
export const signOut = () => api<{ ok: true }>('/api/logout', { method: 'POST', body: {} })

export async function uploadPhoto(
  entityType: TaggableType,
  entityId: string,
  blob: Blob,
  widthPx: number,
  heightPx: number,
): Promise<Photo> {
  const response = await fetch(`/api/photos/${entityType}/${entityId}?widthPx=${widthPx}&heightPx=${heightPx}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'x-boltbook-request': '1', 'content-type': blob.type },
    body: blob,
  })
  if (!response.ok) throw await toApiError(response)
  return (await response.json()) as Photo
}

export const photoUrl = (entityType: TaggableType, entityId: string, photoId: string): string =>
  `/api/photos/${entityType}/${entityId}/${photoId}`

/** Upload the owned PDF; page count is metadata the client read with pdf.js. */
export async function uploadPatternFile(patternId: string, file: File, pageCount: number | null): Promise<PatternFile> {
  const params = new URLSearchParams({ filename: file.name || 'pattern.pdf' })
  if (pageCount !== null && pageCount > 0) params.set('pageCount', String(pageCount))
  const response = await fetch(`/api/patterns/${patternId}/file?${params}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'x-boltbook-request': '1', 'content-type': 'application/pdf' },
    body: file,
  })
  if (!response.ok) throw await toApiError(response)
  return (await response.json()) as PatternFile
}

export async function uploadPatternThumbnail(
  patternId: string,
  fileId: string,
  blob: Blob,
  widthPx: number,
  heightPx: number,
): Promise<PatternFile> {
  const response = await fetch(
    `/api/patterns/${patternId}/file/${fileId}/thumbnail?widthPx=${widthPx}&heightPx=${heightPx}`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'x-boltbook-request': '1', 'content-type': blob.type || 'image/jpeg' },
      body: blob,
    },
  )
  if (!response.ok) throw await toApiError(response)
  return (await response.json()) as PatternFile
}

export const deletePatternFile = (patternId: string, fileId: string) =>
  api<{ ok: true }>(`/api/patterns/${patternId}/file/${fileId}`, { method: 'DELETE' })

export const patternFileUrl = (patternId: string, fileId: string): string =>
  `/api/patterns/${patternId}/file/${fileId}`

export const patternThumbnailUrl = (patternId: string, fileId: string): string =>
  `/api/patterns/${patternId}/file/${fileId}/thumbnail`

export const getLocations = () => api<LocationSummary[]>('/api/locations')

export interface RestoreResult {
  ok: true
  mode: 'replace' | 'merge'
  photos: number
  patternFiles: number
  imported: Record<string, number>
  /** Merge only: records the export brought in, and records it replaced. */
  added: number
  updated: number
  /** Merge only: records left as this instance had deleted them. */
  skipped: number
}

/**
 * Restore an export, or merge one in. Raw bytes, and the mode that says which:
 * `replace` reproduces a known state, `merge` adds without discarding.
 */
export async function restoreExport(file: File, mode: 'replace' | 'merge' = 'replace'): Promise<RestoreResult> {
  const response = await fetch(`/api/import?mode=${mode}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'x-boltbook-request': '1', 'content-type': 'application/zip' },
    body: file,
  })
  if (!response.ok) throw await toApiError(response)
  return (await response.json()) as RestoreResult
}
