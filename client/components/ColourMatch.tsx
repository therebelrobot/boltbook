import { useEffect, useMemo, useState, type ReactElement } from 'react'
import { photoUrl } from '../api'
import { Sheet } from './Sheet'
import { useToast } from './Toast'
import { PhotoFilters, photoFilterStyle } from './PhotoFilters'
import {
  DEFAULT_WHITE_BALANCE,
  gainsFrom,
  inputFromGains,
  isNeutral,
  neutralGains,
  type WhiteBalanceInput,
} from '../whiteBalance'
import { pointInImage } from '../crop'
import { preparePhoto } from '../photo'
import type { Rgb } from '../quantise'
import type { Photo, TaggableType } from '../../shared/model'

interface ColourMatchProps {
  entityId: string
  photos: readonly Photo[]
  onClose: () => void
  onChanged: () => void
}

/**
 * Bring a fabric's photos into agreement (v2-plan §21).
 *
 * One photo is the reference and is not touched; the others are proposed a
 * correction against it. **Nothing is applied until Apply** — the sliders move a
 * preview, and applying stores three gains on the photo row while the bytes stay
 * exactly what the camera wrote, so Reset is free and byte-identical.
 *
 * A tapped neutral is a *proposal*: it prefills the sliders and hands over.
 */
export function ColourMatch({ entityId, photos, onClose, onChanged }: ColourMatchProps) {
  const toast = useToast()
  const [referenceId, setReferenceId] = useState(photos[0]?.id ?? '')
  const others = photos.filter((photo) => photo.id !== referenceId)
  const [targetId, setTargetId] = useState(others[0]?.id ?? '')
  const target = photos.find((photo) => photo.id === targetId) ?? others[0] ?? null
  const [input, setInput] = useState<WhiteBalanceInput>(DEFAULT_WHITE_BALANCE)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)

  // Switching target starts from *its* stored correction, not from whatever was
  // on screen for the last one.
  useEffect(() => {
    setInput(target ? inputFromGains(target.whiteBalance) : DEFAULT_WHITE_BALANCE)
    setPicking(false)
  }, [target?.id])

  const gains = useMemo(() => gainsFrom(input), [input])
  const previewStyle = useMemo(
    () => (isNeutral(gains) ? {} : { filter: `url(#wb-preview)` }),
    [gains],
  )

  const pickNeutral = async (event: React.MouseEvent<HTMLImageElement>): Promise<void> => {
    if (!target) return
    // The synthetic event clears currentTarget once the handler yields, so the
    // geometry the async sampling needs is captured before the first await.
    const click = {
      clientX: event.clientX,
      clientY: event.clientY,
      bounds: event.currentTarget.getBoundingClientRect(),
    }
    setError(null)
    try {
      const response = await fetch(photoUrl(target.entityType as TaggableType, entityId, target.id), {
        credentials: 'same-origin',
      })
      if (!response.ok) throw new Error('Could not read that photo.')
      const working = await preparePhoto(await response.blob(), { maximumEdge: 600 })
      const url = URL.createObjectURL(working.blob)
      try {
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
          const element = new Image()
          element.onload = () => resolve(element)
          element.onerror = () => reject(new Error('Could not read that photo.'))
          element.src = url
        })
        const { x, y } = pointInImage(click.clientX, click.clientY, click.bounds, image.naturalWidth, image.naturalHeight)
        const canvas = document.createElement('canvas')
        canvas.width = 1
        canvas.height = 1
        const context = canvas.getContext('2d', { willReadFrequently: true })
        if (!context) throw new Error('This browser cannot sample a photo.')
        // Sample a small box, not one pixel: a single pixel of noise is not a
        // grey card.
        const size = Math.max(1, Math.round(Math.min(image.naturalWidth, image.naturalHeight) * 0.02))
        context.drawImage(image, Math.max(0, x - size), Math.max(0, y - size), size * 2, size * 2, 0, 0, 1, 1)
        const pixel = context.getImageData(0, 0, 1, 1).data
        const sampled: Rgb = [pixel[0]!, pixel[1]!, pixel[2]!]
        setInput(inputFromGains(neutralGains(sampled)))
        setPicking(false)
      } finally {
        URL.revokeObjectURL(url)
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not sample that photo.')
    }
  }

  const apply = async (): Promise<void> => {
    if (!target) return
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(photoUrl(target.entityType as TaggableType, entityId, target.id), {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'x-boltbook-request': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ whiteBalance: gains }),
      })
      if (!response.ok) throw new Error('Could not save the correction.')
      onChanged()
      toast({ message: 'Correction applied to the photo.' })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the correction.')
    } finally {
      setBusy(false)
    }
  }

  const reset = async (): Promise<void> => {
    if (!target) return
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(photoUrl(target.entityType as TaggableType, entityId, target.id), {
        method: 'PATCH',
        credentials: 'same-origin',
        headers: { 'x-boltbook-request': '1', 'content-type': 'application/json' },
        body: JSON.stringify({ whiteBalance: { red: 1, green: 1, blue: 1 } }),
      })
      if (!response.ok) throw new Error('Could not reset the photo.')
      setInput(DEFAULT_WHITE_BALANCE)
      onChanged()
      toast({ message: 'Photo reset to its original rendering.' })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not reset the photo.')
    } finally {
      setBusy(false)
    }
  }

  const slider = (key: keyof WhiteBalanceInput, label: string, min: number, max: number, step: number): ReactElement => (
    <label className="field" key={key}>
      <span className="label">
        {label} <span className="muted small">{key === 'exposure' ? input.exposure.toFixed(2) : input[key].toFixed(2)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={input[key]}
        onChange={(event) => setInput((current) => ({ ...current, [key]: Number(event.target.value) }))}
      />
    </label>
  )

  return (
    <Sheet title="Match the photos" onClose={onClose}>
      <PhotoFilters photos={photos} />
      <p className="muted small" style={{ marginTop: 0 }}>
        Pick the photo that reads right, then bring the others to it. Nothing changes until Apply; the original bytes are
        never rewritten.
      </p>

      <span className="label" style={{ display: 'block', fontSize: '0.8125rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
        Reference
      </span>
      <div className="photo-grid">
        {photos.map((photo) => (
          <figure key={photo.id}>
            <button
              type="button"
              className={`colour-source${photo.id === referenceId ? ' is-reference' : ''}`}
              onClick={() => {
                setReferenceId(photo.id)
                const next = photos.find((entry) => entry.id !== photo.id) ?? null
                setTargetId(next?.id ?? '')
              }}
              aria-pressed={photo.id === referenceId}
            >
              <img
                src={photoUrl(photo.entityType as TaggableType, entityId, photo.id)}
                alt=""
                style={photoFilterStyle(photo)}
              />
            </button>
            {photo.id === referenceId && <figcaption>reference</figcaption>}
          </figure>
        ))}
      </div>

      {target && (
        <>
          {others.length > 1 && (
            <label className="field">
              <span className="label">Adjusting</span>
              <select value={target.id} onChange={(event) => setTargetId(event.target.value)}>
                {others.map((photo, index) => (
                  <option key={photo.id} value={photo.id}>
                    {photo.role === 'swatch' ? 'Colour photo' : `Photo ${index + 1}`}
                  </option>
                ))}
              </select>
            </label>
          )}

          <div className="wb-preview">
            <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: 'absolute', width: 0, height: 0 }}>
              <defs>
                <filter id="wb-preview" colorInterpolationFilters="sRGB">
                  <feColorMatrix
                    type="matrix"
                    values={[
                      gains.red, 0, 0, 0, 0,
                      0, gains.green, 0, 0, 0,
                      0, 0, gains.blue, 0, 0,
                      0, 0, 0, 1, 0,
                    ].join(' ')}
                  />
                </filter>
              </defs>
            </svg>
            <img
              className={picking ? 'picking' : undefined}
              src={photoUrl(target.entityType as TaggableType, entityId, target.id)}
              alt="The photo as it will be shown"
              style={picking ? {} : previewStyle}
              onClick={(event) => {
                if (picking) void pickNeutral(event)
              }}
            />
          </div>

          <button type="button" className={picking ? 'button primary' : 'button'} onClick={() => setPicking((current) => !current)}>
            {picking ? 'Tap the cloth to pick a neutral' : 'Pick a neutral'}
          </button>

          {slider('temperature', 'Temperature', -1, 1, 0.01)}
          {slider('tint', 'Tint', -1, 1, 0.01)}
          {slider('exposure', 'Exposure', 0.5, 2, 0.01)}

          {error && <p className="error">{error}</p>}

          <div className="actions">
            <button type="button" className="button" onClick={() => void reset()} disabled={busy}>
              Reset photo
            </button>
            <button type="button" className="button" onClick={onClose} disabled={busy}>
              Close
            </button>
            <button type="button" className="button primary" onClick={() => void apply()} disabled={busy}>
              {busy ? 'Saving…' : 'Apply'}
            </button>
          </div>
        </>
      )}
    </Sheet>
  )
}
