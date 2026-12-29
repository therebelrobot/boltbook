import { useState } from 'react'
import { api, photoUrl } from '../api'
import { Sheet } from './Sheet'
import { photoFilterStyle } from './PhotoFilters'
import { useToast } from './Toast'
import { readColours, type ColourProposal } from '../swatch'
import { navigate } from '../router'
import type { FabricSwatch, Photo, TaggableType } from '../../shared/model'

interface ColoursEditorProps {
  fabricId: string
  swatches: readonly FabricSwatch[]
  photos: readonly Photo[]
  onChanged: () => void
}

/**
 * The colour strip on a fabric (v2-plan §18).
 *
 * Tapping a colour asks *"show me cloth like this"* — the stash filtered by
 * OKLab near-colour, not by a word. Reading a photo proposes keys from the
 * pixels; nothing is saved until the person keeps the ones they want, and the
 * photo it was read from is marked as a swatch, so the evidence stays attached.
 *
 * The caveat, said once and quietly: a phone photo's white balance is unknown,
 * so a key is a memory aid and a filter key, not a colour-managed value.
 */
export function ColoursEditor({ fabricId, swatches, photos, onChanged }: ColoursEditorProps) {
  const toast = useToast()
  const [choosing, setChoosing] = useState(false)
  const [reading, setReading] = useState<{ photo: Photo; proposals: ColourProposal[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const remove = async (swatchId: string): Promise<void> => {
    try {
      await api(`/api/fabrics/${fabricId}/swatches/${swatchId}`, { method: 'DELETE' })
      onChanged()
    } catch (caught) {
      toast({ message: caught instanceof Error ? caught.message : 'Could not remove the colour.' })
    }
  }

  const startReading = async (photo: Photo): Promise<void> => {
    setChoosing(false)
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(photoUrl(photo.entityType as TaggableType, photo.entityId, photo.id), {
        credentials: 'same-origin',
      })
      if (!response.ok) throw new Error('Could not read that photo.')
      const { colours } = await readColours(await response.blob(), 6, photo.whiteBalance)
      if (colours.length === 0) throw new Error('That photo has no colours to read.')
      setReading({ photo, proposals: colours })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not read that photo.')
    } finally {
      setBusy(false)
    }
  }

  const save = async (): Promise<void> => {
    if (!reading) return
    setBusy(true)
    setError(null)
    try {
      // Mark the source as a photo *of a colour*, then add the keys kept.
      await fetch(photoUrl(reading.photo.entityType as TaggableType, reading.photo.entityId, reading.photo.id), {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'x-boltbook-request': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ role: 'swatch' }),
      })
      for (const colour of reading.proposals) {
        await api(`/api/fabrics/${fabricId}/swatches`, {
          method: 'POST',
          body: { hex: colour.hex, name: colour.name.trim() === '' ? null : colour.name.trim(), sourcePhotoId: reading.photo.id },
        })
      }
      setReading(null)
      onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the colours.')
    } finally {
      setBusy(false)
    }
  }

  const setProposal = (hex: string, name: string): void =>
    setReading((current) =>
      current ? { ...current, proposals: current.proposals.map((proposal) => (proposal.hex === hex ? { ...proposal, name } : proposal)) } : current,
    )

  const dropProposal = (hex: string): void =>
    setReading((current) => (current ? { ...current, proposals: current.proposals.filter((proposal) => proposal.hex !== hex) } : current))

  return (
    <div className="colours-editor">
      <span className="label" style={{ display: 'block', fontSize: '0.8125rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
        Colours
      </span>

      {swatches.length === 0 && <p className="muted small">No colour keys yet. Read one from a photo to start the strip.</p>}

      {swatches.length > 0 && (
        <div className="swatch-strip">
          {swatches.map((swatch) => (
            <figure key={swatch.id}>
              <button
                type="button"
                className="swatch-chip"
                style={{ background: swatch.hex }}
                aria-label={`Find fabric near ${swatch.name ?? swatch.hex}`}
                title={`Find fabric near ${swatch.name ?? swatch.hex}`}
                onClick={() => navigate('stash', 'fabric', 'all', 'all', swatch.hex)}
              />
              <figcaption>{swatch.name ?? swatch.hex}</figcaption>
              <button type="button" className="swatch-remove" aria-label="Remove colour" onClick={() => void remove(swatch.id)}>
                ×
              </button>
            </figure>
          ))}
        </div>
      )}

      <p className="muted small">
        A phone photo&rsquo;s white balance is unknown, so a key is a memory aid and a filter, not a colour-managed value.
      </p>

      <button type="button" className="button" disabled={busy || photos.length === 0} onClick={() => setChoosing(true)}>
        Read colours from a photo
      </button>

      {error && <p className="error">{error}</p>}

      {choosing && (
        <Sheet title="Which photo?" onClose={() => setChoosing(false)}>
          {photos.length === 0 ? (
            <p className="muted">This fabric has no photos yet.</p>
          ) : (
            <div className="photo-grid">
              {photos.map((photo) => (
                <figure key={photo.id}>
                  <button type="button" className="colour-source" onClick={() => void startReading(photo)}>
                    <img
                      src={photoUrl(photo.entityType as TaggableType, photo.entityId, photo.id)}
                      alt=""
                      style={photoFilterStyle(photo)}
                    />
                  </button>
                </figure>
              ))}
            </div>
          )}
        </Sheet>
      )}

      {reading && (
        <Sheet title="Keep the colours" onClose={() => setReading(null)}>
          <p className="muted small" style={{ marginTop: 0 }}>
            Read {reading.proposals.length} colour{reading.proposals.length === 1 ? '' : 's'} from the photo. Keep the ones that
            are the cloth; rename them if the word is not right.
          </p>
          <ul className="proposal-list">
            {reading.proposals.map((proposal) => (
              <li key={proposal.hex}>
                <span className="swatch-chip" style={{ background: proposal.hex }} aria-hidden="true" />
                <input
                  aria-label={`Name for ${proposal.hex}`}
                  value={proposal.name}
                  onChange={(event) => setProposal(proposal.hex, event.target.value)}
                />
                <span className="muted small">{Math.round(proposal.share * 100)}%</span>
                <button type="button" className="button plain" onClick={() => dropProposal(proposal.hex)} aria-label="Drop this colour">
                  Drop
                </button>
              </li>
            ))}
          </ul>
          {error && <p className="error">{error}</p>}
          <div className="actions">
            <button type="button" className="button" onClick={() => setReading(null)} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="button primary" onClick={() => void save()} disabled={busy || reading.proposals.length === 0}>
              {busy ? 'Saving…' : `Save ${reading.proposals.length} colour${reading.proposals.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </Sheet>
      )}
    </div>
  )
}
