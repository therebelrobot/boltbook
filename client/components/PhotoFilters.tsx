import { isNeutral } from '../whiteBalance'
import type { Photo } from '../../shared/model'

/**
 * White balance is a filter, not new bytes (v2-plan §21).
 *
 * One SVG holds a `feColorMatrix` per corrected photo; every place that draws a
 * photo paints it with `photoFilterStyle`, so the gallery, the detail screen,
 * the row thumbnail and the colour-match preview all show the same thing — and
 * the swatch reader reads the pixels the person is looking at.
 */
export function photoFilterStyle(photo: Pick<Photo, 'id' | 'whiteBalance'>): { filter?: string } {
  if (!photo.whiteBalance || isNeutral(photo.whiteBalance)) return {}
  return { filter: `url(#wb-${photo.id})` }
}

/** Mounted once per screen that draws photos; a no-op when none are corrected. */
export function PhotoFilters({ photos }: { photos: ReadonlyArray<Pick<Photo, 'id' | 'whiteBalance'>> }) {
  const corrected = photos.filter((photo) => photo.whiteBalance && !isNeutral(photo.whiteBalance))
  if (corrected.length === 0) return null
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: 'absolute', width: 0, height: 0 }}>
      <defs>
        {corrected.map((photo) => (
          <filter key={photo.id} id={`wb-${photo.id}`} colorInterpolationFilters="sRGB">
            <feColorMatrix
              type="matrix"
              values={[
                photo.whiteBalance.red, 0, 0, 0, 0,
                0, photo.whiteBalance.green, 0, 0, 0,
                0, 0, photo.whiteBalance.blue, 0, 0,
                0, 0, 0, 1, 0,
              ].join(' ')}
            />
          </filter>
        ))}
      </defs>
    </svg>
  )
}
