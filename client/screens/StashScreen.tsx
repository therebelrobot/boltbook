import { useRef, useState } from 'react'
import { api, photoUrl, uploadPhoto } from '../api'
import { useCollection } from '../useCollection'
import { EntitySheet } from '../components/EntitySheet'
import { PhotoField } from '../components/PhotoField'
import { useToast } from '../components/Toast'
import { photoFilterStyle } from '../components/PhotoFilters'
import { navigate, useRoute } from '../router'
import { preparePhoto, type PreparedPhoto } from '../photo'
import { fabricOriginal, fabricRemaining, formatQuantity, joinMeta, remainingFraction } from '../format'
import { formatStored } from '../units'
import type { LengthUnit } from '../units'
import { useUnit } from '../unitPreference'
import { STASH_KINDS } from '../fields'
import type { StashKindConfig } from '../fields'
import { CLOTH_ROLES } from '../../shared/model'
import type { FabricRole, Photo, Tag } from '../../shared/model'

type Record_ = Record<string, unknown>
type Kind = StashKindConfig['key']

const KINDS: readonly StashKindConfig[] = STASH_KINDS

const text = (value: unknown): string | null => (value === null || value === undefined || value === '' ? null : String(value))
const number = (value: unknown): number | null => (value === null || value === undefined || value === '' ? null : Number(value))

/** Tags get their own line: in the subtitle they crowd out the fields you scan for. */
function TagLine({ item }: { item: Record_ }) {
  const tags = Array.isArray(item.tags) ? (item.tags as string[]) : []
  if (tags.length === 0) return null
  return <span className="meta tags">{tags.map((tag) => `#${tag}`).join(' ')}</span>
}

/** The row thumbnail: the record's first photo when it has one, its initials when not.
 *  The URL comes from the photo's own entityType/entityId, so a row never builds a
 *  URL from the tab it happens to be rendered under. */
function RowThumb({ photo, label }: { photo: Photo | undefined; label: string }) {
  if (photo) {
    return (
      <img
        className="swatch"
        src={photoUrl(photo.entityType, photo.entityId, photo.id)}
        alt=""
        width={44}
        height={44}
        style={photoFilterStyle(photo)}
      />
    )
  }
  return (
    <span className="swatch" aria-hidden="true">
      {label.slice(0, 2)}
    </span>
  )
}

/** The yardage meter: remaining against original (design brief §7). */
function Meter({ remaining, original }: { remaining: number | null; original: number | null }) {
  const fraction = remainingFraction(remaining, original)
  if (fraction === null) return null
  return (
    <div className="meter" role="img" aria-label={`${Math.round(fraction * 100)}% remaining`}>
      <div className="remaining" style={{ width: `${fraction * 100}%` }} />
    </div>
  )
}

function Row({ kind, item, unit, onOpen }: { kind: Kind; item: Record_; unit: LengthUnit; onOpen: () => void }) {
  const name = String(item.name ?? item.title ?? '')
  const photos = (item.photos as Photo[] | undefined) ?? []
  /** A thread's initials are its colour's, when there is one; every other kind shows its name's. */
  const thumbFor = (fallback: string) => <RowThumb photo={photos[0]} label={fallback} />

  if (kind === 'fabric') {
    // The totals are derived: the sum of the cuts, never a stored second truth.
    const cuts = (item.cuts as Array<{ lengthMm: number | null; originalLengthMm: number | null }> | undefined) ?? []
    const remaining = fabricRemaining({ cuts })
    const original = fabricOriginal({ cuts })
    return (
      <button type="button" className="row" onClick={onOpen}>
        {thumbFor(name)}
        <span className="body">
          <span className="title">{name}</span>
          <span className="meta">
            {joinMeta([
              // The default cloth is the garment; naming it on every row would be noise.
              text(item.role) && text(item.role) !== 'garment' ? text(item.role) : null,
              text(item.fibre),
              text(item.weight),
              text(item.colour),
              text(item.artist),
              text(item.location),
            ]) || 'No details yet'}
          </span>
          <TagLine item={item} />
          <Meter remaining={remaining} original={original} />
        </span>
        <span className="right">
          {formatStored(remaining, 'fabricLength', unit)}
          <span className="sub">left</span>
        </span>
      </button>
    )
  }

  if (kind === 'thread') {
    return (
      <button type="button" className="row" onClick={onOpen}>
        {thumbFor(text(item.colour)?.slice(0, 2) ?? 'th')}
        <span className="body">
          <span className="title">{name}</span>
          <span className="meta">{joinMeta([text(item.brand), text(item.fibre), text(item.colour), text(item.location)]) || 'No details yet'}</span>
          <TagLine item={item} />
        </span>
        <span className="right">{formatStored(number(item.lengthM), 'threadLength', unit)}</span>
      </button>
    )
  }

  if (kind === 'notion') {
    return (
      <button type="button" className="row" onClick={onOpen}>
        {thumbFor(name)}
        <span className="body">
          <span className="title">{name}</span>
          <span className="meta">{joinMeta([text(item.kind), text(item.colour), text(item.location), text(item.spec)]) || 'No details yet'}</span>
          <TagLine item={item} />
        </span>
        <span className="right">{formatQuantity(number(item.quantity), text(item.unit))}</span>
      </button>
    )
  }

  return (
    <button type="button" className="row" onClick={onOpen}>
      {thumbFor(name)}
      <span className="body">
        <span className="title">{name}</span>
        <span className="meta">{joinMeta([text(item.category)?.replace('_', ' '), text(item.brand), text(item.spec), text(item.location)]) || 'No details yet'}</span>
        <TagLine item={item} />
        {item.needsAttention === true && <span className="warn-line">Needs attention</span>}
      </span>
      <span className="right">{formatQuantity(number(item.quantity))}</span>
    </button>
  )
}

/** Dropping the server-owned fields, so an undo re-creates rather than conflicts. */
function storable(record: Record_): Record_ {
  const copy: Record_ = {}
  for (const [key, value] of Object.entries(record)) {
    if (key === 'id' || key === 'photos' || key === 'cuts' || key === 'createdAt' || key === 'updatedAt') continue
    copy[key] = value
  }
  return copy
}

const isClothRole = (value: string | undefined): value is FabricRole =>
  value !== undefined && (CLOTH_ROLES as readonly string[]).includes(value)

export function StashScreen() {
  // Which kind, which tag and which role are part of the address, so Back
  // returns to the list exactly as it was left and a filtered list is linkable.
  // The shape is `#/stash/<kind>/<role>/<tag>`, with `all` for an unset one; an
  // older link with a bare tag in the first segment still reads as that tag.
  const route = useRoute()
  const kind: Kind = KINDS.some((entry) => entry.key === route.id) ? (route.id as Kind) : 'fabric'
  const [first, second, third] = route.rest
  // The third segment is a hex colour: "show me cloth like this" (v2-plan §18).
  const colourFilter = third !== undefined && third !== '' ? third : null
  const roleFilter: FabricRole | null = isClothRole(first) ? first : null
  const tagFilter: string | null = isClothRole(first)
    ? second !== undefined && second !== 'all'
      ? second
      : null
    : first !== undefined && first !== 'all'
      ? first
      : null
  const go = (next: { kind?: Kind; tag?: string | null; role?: FabricRole | null; colour?: string | null }): void => {
    const nextKind = next.kind ?? kind
    const nextTag = next.tag === undefined ? tagFilter : next.tag
    const nextRole = next.role === undefined ? roleFilter : next.role
    const nextColour = next.colour === undefined ? colourFilter : next.colour
    // Role first so a tag-only link stays a single segment (`#/stash/notion/jeans`);
    // a colour adds the third.
    const segments = nextRole || nextTag || nextColour ? [nextRole ?? 'all', nextTag ?? 'all'] : []
    if (nextColour) segments.push(nextColour)
    navigate('stash', nextKind, ...segments)
  }
  const setKind = (next: Kind): void => go({ kind: next })
  const setTagFilter = (next: string | null): void => go({ tag: next })
  const setRoleFilter = (next: FabricRole | null): void => go({ role: next })
  const config = KINDS.find((entry) => entry.key === kind) ?? KINDS[0]!
  const query = [
    roleFilter ? `role=${encodeURIComponent(roleFilter)}` : null,
    tagFilter ? `tag=${encodeURIComponent(tagFilter)}` : null,
    colourFilter ? `colour=${encodeURIComponent(colourFilter)}` : null,
  ]
    .filter(Boolean)
    .join('&')
  const path = query ? `${config.path}?${query}` : config.path
  const { items, error, reload } = useCollection<Record_>(path)
  const tagList = useCollection<Tag>('/api/tags')
  const toast = useToast()
  const [sheet, setSheet] = useState<{ mode: 'create' } | { mode: 'edit'; id: string } | null>(null)
  const [pendingPhoto, setPendingPhoto] = useState<File | null>(null)
  // Set when the cropper has framed the pending photo; it is what gets uploaded.
  const [pendingPrepared, setPendingPrepared] = useState<PreparedPhoto | null>(null)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const photoInputRef = useRef<HTMLInputElement>(null)
  // Read at file-arrival time, so the input does not need to be re-rendered per target.
  const photoTargetRef = useRef<string | null>(null)
  const { unit } = useUnit()

  const record = sheet?.mode === 'edit' ? items?.find((item) => item.id === sheet.id) ?? null : null

  /**
   * Open the camera. The click must happen inside a real user gesture — iOS
   * Safari refuses a programmatic click on a file input without user
   * activation, which is why this is called from the tap and not from an effect.
   */
  const requestPhoto = (fabricId: string | null): void => {
    photoTargetRef.current = fabricId
    setPhotoError(null)
    photoInputRef.current?.click()
  }

  const onPhotoChosen = async (file: File | null): Promise<void> => {
    if (!file) return
    const target = photoTargetRef.current
    if (!target) {
      // Creating: hold it until the record exists to attach it to.
      setPendingPhoto(file)
      setPendingPrepared(null)
      return
    }
    setPhotoError(null)
    try {
      const prepared = await preparePhoto(file)
      await uploadPhoto(kind, target, prepared.blob, prepared.widthPx, prepared.heightPx)
      await reload()
    } catch (caught) {
      setPhotoError(caught instanceof Error ? caught.message : 'Could not add the photo.')
    }
  }

  /** Fabric and notions are camera-first (design brief §7); the rest take a photo in the form. */
  const cameraFirst = kind === 'fabric' || kind === 'notion'

  const openCreate = (withCamera: boolean): void => {
    setPendingPhoto(null)
    setPendingPrepared(null)
    setPhotoError(null)
    setSheet({ mode: 'create' })
    // Camera-first: the form opens *with* the camera, from this same tap.
    if (withCamera) requestPhoto(null)
  }

  const save = async (values: Record_): Promise<void> => {
    if (sheet?.mode === 'edit') {
      await api(`${config.path}/${sheet.id}`, { method: 'PUT', body: values })
    } else {
      const created = await api<{ id: string }>(config.path, { method: 'POST', body: values })
      const prepared = pendingPrepared ?? (pendingPhoto ? await preparePhoto(pendingPhoto) : null)
      if (prepared) {
        await uploadPhoto(kind, created.id, prepared.blob, prepared.widthPx, prepared.heightPx)
      }
      setPendingPhoto(null)
      setPendingPrepared(null)
    }
    await reload()
    await tagList.reload()
  }

  const remove = async (): Promise<void> => {
    if (sheet?.mode !== 'edit') return
    const snapshot = items?.find((item) => item.id === sheet.id)
    await api(`${config.path}/${sheet.id}`, { method: 'DELETE' })
    await reload()
    await tagList.reload()
    if (snapshot) {
      toast({
        message: `${config.singular} deleted.`,
        actionLabel: 'Undo',
        onAction: async () => {
          const created = await api<{ id: string }>(config.path, { method: 'POST', body: storable(snapshot) })
          // A fabric's lengths live on its cuts; put the pieces back too.
          if (kind === 'fabric') {
            const cuts = (snapshot.cuts as Array<Record<string, unknown>> | undefined) ?? []
            for (const cut of cuts) {
              await api(`${config.path}/${created.id}/cuts`, {
                method: 'POST',
                body: {
                  lengthMm: cut.lengthMm ?? null,
                  originalLengthMm: cut.originalLengthMm ?? null,
                  costMinor: cut.costMinor ?? null,
                  currency: cut.currency ?? null,
                  acquiredOn: cut.acquiredOn ?? null,
                },
              })
            }
          }
          await reload()
        },
      })
    }
  }

  const photos = (record?.photos as Photo[] | undefined) ?? []

  return (
    <>
      <div className="segmented" role="group" aria-label="What to show">
        {KINDS.map((entry) => (
          <button
            type="button"
            key={entry.key}
            aria-pressed={entry.key === kind}
            onClick={() => {
              setKind(entry.key)
              setSheet(null)
            }}
          >
            {entry.label}
          </button>
        ))}
      </div>

      {kind === 'fabric' && colourFilter && (
        // A colour filter with no visible control is a trap; say what is on and
        // offer the way off it (v2-plan §18).
        <div className="segmented" role="group" aria-label="Filter by colour">
          <span className="swatch-chip" style={{ background: colourFilter }} aria-hidden="true" />
          <span className="muted small">cloth near this colour</span>
          <button type="button" onClick={() => go({ colour: null })}>
            Clear colour
          </button>
        </div>
      )}

      {kind === 'fabric' && (
        // "Show me my linings" — a first-class filter, not a tag convention
        // (v2-plan §22). Only fabric has a role.
        <div className="segmented" role="group" aria-label="Filter by role">
          <button type="button" aria-pressed={roleFilter === null} onClick={() => setRoleFilter(null)}>
            Any role
          </button>
          {CLOTH_ROLES.map((role) => (
            <button
              key={role}
              type="button"
              aria-pressed={roleFilter === role}
              onClick={() => setRoleFilter(roleFilter === role ? null : role)}
            >
              {role}
            </button>
          ))}
        </div>
      )}

      {(tagList.items ?? []).length > 0 && (
        <div className="segmented" role="group" aria-label="Filter by tag">
          <button type="button" aria-pressed={tagFilter === null} onClick={() => setTagFilter(null)}>
            All
          </button>
          {(tagList.items ?? []).map((tag) => (
            <button
              type="button"
              key={tag.id}
              aria-pressed={tagFilter === tag.name}
              onClick={() => {
                setTagFilter(tagFilter === tag.name ? null : tag.name)
                setSheet(null)
              }}
            >
              {tag.name}
            </button>
          ))}
        </div>
      )}

      {error && <p className="error">{error}</p>}

      {items === null ? (
        <p className="empty">Loading…</p>
      ) : items.length === 0 ? (
        <div className="empty">
          <p>Nothing in the {config.label.toLowerCase()} yet.</p>
          <button type="button" className="button primary" onClick={() => openCreate(cameraFirst)}>
            Add the first one
          </button>
        </div>
      ) : (
        <div className="card">
          {items.map((item) => (
            <Row key={String(item.id)} kind={kind} item={item} unit={unit} onOpen={() => navigate(kind, String(item.id))} />
          ))}
        </div>
      )}

      {items !== null && items.length > 0 && (
        <button type="button" className="fab" onClick={() => openCreate(cameraFirst)}>
          Add {config.label.toLowerCase()}
        </button>
      )}

      {sheet && (
        <EntitySheet
          key={sheet.mode === 'edit' ? sheet.id : 'new'}
          title={sheet.mode === 'edit' ? `Edit ${config.singular.toLowerCase()}` : `New ${config.singular.toLowerCase()}`}
          fields={config.fields}
          record={record}
          onSave={save}
          onDelete={sheet.mode === 'edit' ? remove : undefined}
          onClose={() => {
            setSheet(null)
            setPendingPhoto(null)
            setPendingPrepared(null)
          }}
          leading={
            <>
              <PhotoField
                entityType={kind}
                entityId={sheet.mode === 'edit' ? sheet.id : null}
                photos={photos}
                pendingFile={pendingPhoto}
                pendingPrepared={pendingPrepared}
                onPendingFile={setPendingPhoto}
                onPendingPrepared={setPendingPrepared}
                onChanged={() => void reload()}
                onRequestPhoto={requestPhoto}
              />
              {photoError && <p className="error">{photoError}</p>}
            </>
          }
        />
      )}

      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        style={{ display: 'none' }}
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null
          event.target.value = ''
          void onPhotoChosen(file)
        }}
      />
    </>
  )
}
