import { useRef, useState } from 'react'
import {
  deletePatternFile,
  patternFileUrl,
  patternThumbnailUrl,
  uploadPatternFile,
  uploadPatternThumbnail,
} from '../api'
import { formatBytes, joinMeta } from '../format'
import { inspectPdf } from '../pdf'
import { TiledPrintScreen } from '../screens/TiledPrintScreen'
import type { PatternFile } from '../../shared/model'

interface PatternFileFieldProps {
  patternId: string
  patternName: string
  files: PatternFile[]
  onChanged: () => void
}

/**
 * The owned PDFs: attach one or several, open, print tiled, and remove.
 * Page count and the thumbnail are read in the browser, so no PDF parser or
 * renderer runs on the server (docs/technical-design.md §7).
 */
export function PatternFileField({ patternId, patternName, files, onChanged }: PatternFileFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [tiledFile, setTiledFile] = useState<PatternFile | null>(null)

  const onChosen = async (chosen: File[]): Promise<void> => {
    if (chosen.length === 0) return
    setBusy(true)
    setError(null)
    setNote(null)
    const previewFailures: string[] = []
    const uploadFailures: string[] = []
    let stored = 0
    try {
      for (const file of chosen) {
        if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
          uploadFailures.push(`${file.name} is not a PDF.`)
          continue
        }
        try {
          const data = await file.arrayBuffer()
          let inspection: Awaited<ReturnType<typeof inspectPdf>> | null = null
          try {
            inspection = await inspectPdf(data)
          } catch {
            // A PDF can be valid and still defeat the preview (encrypted, odd
            // fonts). Storing it is the point; the preview is the bonus.
            inspection = null
          }

          const uploaded = await uploadPatternFile(patternId, file, inspection?.pageCount ?? null)
          stored += 1
          if (inspection?.thumbnail) {
            try {
              await uploadPatternThumbnail(
                patternId,
                uploaded.id,
                inspection.thumbnail,
                inspection.thumbnailWidthPx,
                inspection.thumbnailHeightPx,
              )
            } catch {
              previewFailures.push(file.name)
            }
          } else {
            previewFailures.push(file.name)
          }
        } catch (caught) {
          uploadFailures.push(caught instanceof Error ? `${file.name}: ${caught.message}` : `${file.name} could not be stored.`)
        }
      }

      if (stored > 0) await onChanged()
      if (uploadFailures.length > 0) setError(uploadFailures.join(' '))
      if (previewFailures.length > 0) {
        setNote(
          stored === 1
            ? 'The PDF is stored. This one could not be previewed.'
            : 'The PDFs are stored. These could not be previewed: ' + previewFailures.join(', ') + '.',
        )
      }
    } finally {
      setBusy(false)
    }
  }

  const remove = async (file: PatternFile): Promise<void> => {
    if (!window.confirm(`Remove “${file.filename}”? The record and its views stay.`)) return
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      await deletePatternFile(patternId, file.id)
      await onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not remove the PDF.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pattern-file">
      <div className="section-head">
        <span className="label">Pattern PDFs</span>
        {files.length > 0 && (
          <span className="chip">
            {files.length} file{files.length === 1 ? '' : 's'}
          </span>
        )}
      </div>

      {files.map((file) => (
        <div className="file-card" key={file.id}>
          {file.thumbnail ? (
            <img
              className="file-thumb"
              src={patternThumbnailUrl(patternId, file.id)}
              alt=""
              width={84}
              height={84}
            />
          ) : (
            <span className="file-thumb placeholder" aria-hidden="true">
              PDF
            </span>
          )}
          <div className="file-body">
            <a
              className="file-name"
              href={patternFileUrl(patternId, file.id)}
              target="_blank"
              rel="noreferrer"
            >
              {file.filename}
            </a>
            <span className="meta">
              {joinMeta([
                file.pageCount ? `${file.pageCount} page${file.pageCount === 1 ? '' : 's'}` : null,
                formatBytes(file.byteSize),
              ])}
            </span>
            <div className="file-actions">
              <a
                className="button"
                href={patternFileUrl(patternId, file.id)}
                target="_blank"
                rel="noreferrer"
              >
                Open
              </a>
              <button type="button" className="button" disabled={busy} onClick={() => setTiledFile(file)}>
                Print tiled
              </button>
              <button type="button" className="button danger" disabled={busy} onClick={() => void remove(file)}>
                Remove
              </button>
            </div>
          </div>
        </div>
      ))}

      <button type="button" className="button" disabled={busy} onClick={() => inputRef.current?.click()}>
        {busy ? 'Reading the PDFs…' : files.length === 0 ? 'Attach a pattern PDF' : 'Add another PDF'}
      </button>

      {error && <p className="error">{error}</p>}
      {note && <p className="muted">{note}</p>}

      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        style={{ display: 'none' }}
        onChange={(event) => {
          const chosen = Array.from(event.target.files ?? [])
          event.target.value = ''
          void onChosen(chosen)
        }}
      />

      {tiledFile && (
        <TiledPrintScreen
          patternName={patternName}
          patternId={patternId}
          file={tiledFile}
          onClose={() => setTiledFile(null)}
        />
      )}
    </div>
  )
}
