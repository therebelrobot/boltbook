import { useEffect, useState } from 'react'
import { photoUrl, uploadPhoto } from '../api'
import { ColourMatch } from './ColourMatch'
import { PhotoCropper } from './PhotoCropper'
import { PhotoFilters, photoFilterStyle } from './PhotoFilters'
import type { PreparedPhoto } from '../photo'
import type { Photo, TaggableType } from '../../shared/model'

interface PhotoFieldProps {
  /** What kind of record the photos hang on. */
  entityType: TaggableType
  /** Null while creating: the photo is held and uploaded once the record exists. */
  entityId: string | null
  photos: Photo[]
  /** The file taken or picked, held until the record exists. */
  pendingFile: File | null
  /** A framed pending photo, if the cropper has run on it. */
  pendingPrepared: PreparedPhoto | null
  onPendingFile: (file: File | null) => void
  onPendingPrepared: (prepared: PreparedPhoto | null) => void
  onChanged: () => void
  /**
   * Asks the screen to open the camera. The click has to come from a real user
   * gesture — iOS refuses a programmatic one — so the input lives on the screen
   * and this only forwards the intent.
   */
  onRequestPhoto: (entityId: string | null) => void
}

/**
 * Photos on a record: take another, remove, and **frame** one — before upload,
 * or on a photo already stored (v2-plan §13). Replacing a stored photo uploads
 * the new bytes and then deletes the old id; the id is the cache key, so the
 * old URL simply stops resolving.
 */
export function PhotoField({
  entityType,
  entityId,
  photos,
  pendingFile,
  pendingPrepared,
  onPendingFile,
  onPendingPrepared,
  onChanged,
  onRequestPhoto,
}: PhotoFieldProps) {
  const [removing, setRemoving] = useState(false)
  const [pendingUrl, setPendingUrl] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ blob: Blob; photoId: string | null } | null>(null)
  const [matching, setMatching] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    // The framed version wins: it is what will be uploaded.
    const source = pendingPrepared?.blob ?? pendingFile
    if (!source) {
      setPendingUrl(null)
      return
    }
    const url = URL.createObjectURL(source)
    setPendingUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [pendingFile, pendingPrepared])

  const remove = async (photoId: string): Promise<void> => {
    if (!entityId) return
    setRemoving(true)
    try {
      await fetch(photoUrl(entityType, entityId, photoId), {
        method: 'DELETE',
        credentials: 'same-origin',
        headers: { 'x-boltbook-request': '1' },
      })
      onChanged()
    } finally {
      setRemoving(false)
    }
  }

  const startAdjust = async (photo: Photo): Promise<void> => {
    if (!entityId) return
    setError(null)
    try {
      const response = await fetch(photoUrl(entityType, entityId, photo.id), { credentials: 'same-origin' })
      if (!response.ok) throw new Error('Could not read that photo.')
      setEditing({ blob: await response.blob(), photoId: photo.id })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not read that photo.')
    }
  }

  const saveAdjust = async (prepared: PreparedPhoto): Promise<void> => {
    try {
      if (editing?.photoId === null || editing === null) {
        onPendingPrepared(prepared)
      } else if (entityId) {
        // Upload first, then drop the old id: a failed upload leaves the
        // original photo in place rather than losing it.
        await uploadPhoto(entityType, entityId, prepared.blob, prepared.widthPx, prepared.heightPx)
        await fetch(photoUrl(entityType, entityId, editing.photoId), {
          method: 'DELETE',
          credentials: 'same-origin',
          headers: { 'x-boltbook-request': '1' },
        })
        onChanged()
      }
      setEditing(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not replace the photo.')
    }
  }

  return (
    <div style={{ marginBottom: '0.75rem' }}>
      <span className="label" style={{ display: 'block', fontSize: '0.8125rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
        Photos
      </span>

      <PhotoFilters photos={photos} />

      {entityId
        ? photos.length > 0 && (
            <div className="photo-grid">
              {photos.map((photo) => (
                <figure key={photo.id}>
                  <img
                    src={photoUrl(entityType, entityId, photo.id)}
                    alt=""
                    width={photo.widthPx ?? undefined}
                    height={photo.heightPx ?? undefined}
                    style={photoFilterStyle(photo)}
                  />
                  <button type="button" aria-label="Remove photo" className="photo-remove" disabled={removing} onClick={() => void remove(photo.id)}>
                    ×
                  </button>
                  <button type="button" className="photo-adjust" onClick={() => void startAdjust(photo)}>
                    Adjust
                  </button>
                  {/* What the picture is of: a flat patch of colour, not cloth in the world. */}
                  {photo.role === 'swatch' && <span className="photo-role">colour</span>}
                </figure>
              ))}
            </div>
          )
        : pendingUrl && (
            <div className="photo-grid">
              <figure>
                <img src={pendingUrl} alt="" />
                <button
                  type="button"
                  aria-label="Remove photo"
                  onClick={() => {
                    onPendingFile(null)
                    onPendingPrepared(null)
                  }}
                >
                  ×
                </button>
                {pendingFile && (
                  <button type="button" className="photo-adjust" onClick={() => setEditing({ blob: pendingFile, photoId: null })}>
                    Adjust
                  </button>
                )}
              </figure>
            </div>
          )}

      {error && <p className="error">{error}</p>}

      <div className="inline-actions">
        <button type="button" className="button" onClick={() => onRequestPhoto(entityId)}>
          {pendingFile || photos.length > 0 ? 'Add another photo' : 'Take a photo'}
        </button>
        {/* Colour agreement is a cloth problem, so it is offered for fabric only
            and only when there is something to agree (v2-plan §21). */}
        {entityType === 'fabric' && entityId && photos.length >= 2 && (
          <button type="button" className="button" onClick={() => setMatching(true)}>
            Match photos
          </button>
        )}
      </div>

      {matching && entityId && (
        <ColourMatch entityId={entityId} photos={photos} onClose={() => setMatching(false)} onChanged={onChanged} />
      )}

      {editing && (
        <PhotoCropper
          source={editing.blob}
          title={editing.photoId === null ? 'Frame the photo' : 'Reframe the photo'}
          onCancel={() => setEditing(null)}
          onSave={saveAdjust}
        />
      )}
    </div>
  )
}
