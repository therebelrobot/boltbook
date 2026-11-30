import { useEffect, useMemo, useRef, useState } from 'react'
import { Sheet } from './Sheet'
import {
  fitAspect,
  normalizeDegrees,
  rotatedFrameSize,
  rotatedPlacement,
  type CropRect,
  type Size,
} from '../crop'
import { preparePhoto, type PreparedPhoto } from '../photo'

/** Fractions of the rotated frame, so a window resize cannot lose the crop. */
interface FractionRect {
  x: number
  y: number
  width: number
  height: number
}

const asFractions = (rect: CropRect, frame: Size): FractionRect => ({
  x: rect.x / frame.width,
  y: rect.y / frame.height,
  width: rect.width / frame.width,
  height: rect.height / frame.height,
})

const fromFractions = (rect: FractionRect, frame: Size): CropRect => ({
  x: rect.x * frame.width,
  y: rect.y * frame.height,
  width: rect.width * frame.width,
  height: rect.height * frame.height,
})

const clampFractions = (rect: FractionRect): FractionRect => {
  const width = Math.min(Math.max(rect.width, 0.02), 1)
  const height = Math.min(Math.max(rect.height, 0.02), 1)
  return {
    x: Math.min(Math.max(rect.x, 0), 1 - width),
    y: Math.min(Math.max(rect.y, 0), 1 - height),
    width,
    height,
  }
}

type Ratio = 'free' | 'square' | 'strip'
/** A selvedge strip and a print square are the two shapes this app actually wants. */
const RATIOS: Record<Ratio, number | null> = { free: null, square: 1, strip: 4 }

const FULL: FractionRect = { x: 0, y: 0, width: 1, height: 1 }
const DISPLAY_MAX = 560

interface PhotoCropperProps {
  source: Blob
  title?: string
  onCancel: () => void
  onSave: (prepared: PreparedPhoto) => void | Promise<void>
}

/**
 * Crop and quarter-turn, before upload or on a photo already stored
 * (v2-plan §13).
 *
 * The preview is drawn with the **same placement maths** the upload uses
 * (`client/crop.ts`), so what is framed is what is saved. The save is one
 * re-encode: crop, turns, downscale and the EXIF strip together — never two
 * lossy passes.
 */
export function PhotoCropper({ source, title = 'Frame the photo', onCancel, onSave }: PhotoCropperProps) {
  const [preview, setPreview] = useState<{ url: string; image: HTMLImageElement } | null>(null)
  const [rotation, setRotation] = useState(0)
  const [ratio, setRatio] = useState<Ratio>('free')
  const [crop, setCrop] = useState<FractionRect>(FULL)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const drag = useRef<{ mode: 'move' | 'nw' | 'ne' | 'sw' | 'se'; x: number; y: number; start: FractionRect } | null>(null)

  // Decode once, at preview size, through the same path the upload uses — so a
  // HEIC from a camera roll renders here too, and EXIF orientation is applied.
  useEffect(() => {
    let cancelled = false
    let url: string | null = null
    setPreview(null)
    setError(null)
    setCrop(FULL)
    void (async () => {
      try {
        const prepared = await preparePhoto(source, { maximumEdge: 1400 })
        if (cancelled) return
        url = URL.createObjectURL(prepared.blob)
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
          const element = new Image()
          element.onload = () => resolve(element)
          element.onerror = () => reject(new Error('Could not show that photo.'))
          element.src = url!
        })
        if (!cancelled) setPreview({ url, image })
      } catch (caught) {
        if (!cancelled) setError(caught instanceof Error ? caught.message : 'Could not read that photo.')
      }
    })()
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [source])

  const frame = useMemo(
    () =>
      preview
        ? rotatedFrameSize(
            preview.image.naturalWidth,
            preview.image.naturalHeight,
            (rotation * Math.PI) / 180,
          )
        : null,
    [preview, rotation],
  )
  // The frame box is sized by aspect ratio and capped at the sheet's width; the
  // canvas is drawn at full frame resolution and stretched to that box. Sizing
  // the canvas itself and then letting `max-width` clamp it squashed the image.
  const displayWidth = frame ? Math.min(DISPLAY_MAX, frame.width) : 0

  // Draw the turned frame, with the same placement the upload replays.
  useEffect(() => {
    if (!preview || !frame || !canvasRef.current) return
    const canvas = canvasRef.current
    canvas.width = frame.width
    canvas.height = frame.height
    const context = canvas.getContext('2d')
    if (!context) return
    // Placement is in *source* pixels: the canvas is the turned frame, and the
    // transform is what puts the unturned image into it.
    const sourceWidth = preview.image.naturalWidth
    const sourceHeight = preview.image.naturalHeight
    const placement = rotatedPlacement((rotation * Math.PI) / 180, sourceWidth, sourceHeight)
    context.save()
    context.translate(placement.originX, placement.originY)
    context.rotate(placement.rotation)
    context.drawImage(preview.image, 0, 0, sourceWidth, sourceHeight)
    context.restore()
  }, [preview, frame, rotation])

  const rotate = (): void => {
    // The 90° shortcut still resets the crop to the whole new frame:
    // predictable, and it cannot leave a box hanging over an edge.
    setRotation((current) => normalizeDegrees(current + 90))
    setCrop(FULL)
  }

  const chooseRatio = (next: Ratio): void => {
    setRatio(next)
    const aspect = RATIOS[next]
    if (aspect === null || !frame) return
    setCrop(asFractions(fitAspect(fromFractions(crop, frame), aspect, frame), frame))
  }

  const pointerFraction = (event: React.PointerEvent): { x: number; y: number } => {
    const bounds = overlayRef.current!.getBoundingClientRect()
    return { x: (event.clientX - bounds.left) / bounds.width, y: (event.clientY - bounds.top) / bounds.height }
  }

  const startDrag = (mode: 'move' | 'nw' | 'ne' | 'sw' | 'se', event: React.PointerEvent): void => {
    event.preventDefault()
    event.stopPropagation()
    ;(event.currentTarget as Element).setPointerCapture?.(event.pointerId)
    const point = pointerFraction(event)
    drag.current = { mode, x: point.x, y: point.y, start: crop }
  }

  const onPointerMove = (event: React.PointerEvent): void => {
    const state = drag.current
    if (!state || !frame) return
    const point = pointerFraction(event)
    const dx = point.x - state.x
    const dy = point.y - state.y
    const start = state.start
    const aspect = RATIOS[ratio]

    let next: FractionRect
    if (state.mode === 'move') {
      next = clampFractions({ ...start, x: start.x + dx, y: start.y + dy })
    } else {
      const anchorX = state.mode.includes('w') ? start.x + start.width : start.x
      const anchorY = state.mode.includes('n') ? start.y + start.height : start.y
      const width = Math.max(0.02, state.mode.includes('w') ? start.width - dx : start.width + dx)
      const height = Math.max(0.02, state.mode.includes('n') ? start.height - dy : start.height + dy)
      next = clampFractions({
        x: state.mode.includes('w') ? anchorX - width : anchorX,
        y: state.mode.includes('n') ? anchorY - height : anchorY,
        width,
        height,
      })
    }

    // A locked ratio is re-fitted after the drag, so "Square" stays square
    // rather than drifting when the box meets an edge.
    if (aspect !== null) next = asFractions(fitAspect(fromFractions(next, frame), aspect, frame), frame)
    setCrop(next)
  }

  const endDrag = (): void => {
    drag.current = null
  }

  const save = async (): Promise<void> => {
    if (!frame) return
    setBusy(true)
    setError(null)
    try {
      const prepared = await preparePhoto(source, {
        crop: fromFractions(crop, frame),
        rotationDegrees: rotation,
      })
      await onSave(prepared)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not prepare the photo.')
    } finally {
      setBusy(false)
    }
  }

  const handles: Array<'nw' | 'ne' | 'sw' | 'se'> = ['nw', 'ne', 'sw', 'se']

  return (
    <Sheet title={title} onClose={onCancel}>
      {error && <p className="error">{error}</p>}
      {!preview && !error && <p className="empty">Preparing the photo…</p>}

      {preview && frame && (
        <>
          <div
            className="cropper-frame"
            style={{ width: displayWidth, maxWidth: '100%', aspectRatio: `${frame.width} / ${frame.height}` }}
          >
            <canvas ref={canvasRef} aria-label="The photo as it will be saved" />
            <div ref={overlayRef} className="cropper-overlay" onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag}>
              <div
                className="cropper-box"
                style={{
                  left: `${crop.x * 100}%`,
                  top: `${crop.y * 100}%`,
                  width: `${crop.width * 100}%`,
                  height: `${crop.height * 100}%`,
                }}
                onPointerDown={(event) => startDrag('move', event)}
              >
                {handles.map((handle) => (
                  <span
                    key={handle}
                    className={`cropper-handle ${handle}`}
                    role="presentation"
                    onPointerDown={(event) => startDrag(handle, event)}
                  />
                ))}
              </div>
            </div>
          </div>

          <p className="muted small" style={{ marginTop: '0.5rem' }}>
            Drag the box to frame it; drag a corner to resize.
          </p>

          <div className="segmented" role="group" aria-label="Crop shape">
            <button type="button" aria-pressed={ratio === 'free'} onClick={() => chooseRatio('free')}>
              Free
            </button>
            <button type="button" aria-pressed={ratio === 'square'} onClick={() => chooseRatio('square')}>
              Square
            </button>
            <button type="button" aria-pressed={ratio === 'strip'} onClick={() => chooseRatio('strip')}>
              Strip
            </button>
          </div>

          <label className="field cropper-angle" htmlFor="cropper-angle">
            <span className="label">Fine rotation</span>
            <div className="cropper-angle-control">
              <input
                id="cropper-angle"
                type="range"
                min={-180}
                max={180}
                step={1}
                value={rotation}
                onChange={(event) => setRotation(Number(event.target.value))}
              />
              <output htmlFor="cropper-angle">{rotation}°</output>
            </div>
          </label>

          <div className="actions">
            <button type="button" className="button" onClick={rotate}>
              Rotate 90°
            </button>
            <button type="button" className="button" onClick={() => setRotation(0)} disabled={rotation === 0}>
              Straighten
            </button>
            <button type="button" className="button" onClick={onCancel} disabled={busy}>
              Cancel
            </button>
            <button type="button" className="button primary" onClick={() => void save()} disabled={busy}>
              {busy ? 'Saving…' : 'Use this photo'}
            </button>
          </div>
        </>
      )}
    </Sheet>
  )
}
