import { useEffect, useRef, useState } from 'react'
import { api, patternThumbnailUrl, photoUrl, uploadPatternFile, uploadPatternThumbnail, uploadPhoto } from '../api'
import { useCollection } from '../useCollection'
import { EntitySheet } from '../components/EntitySheet'
import { PatternFileField } from '../components/PatternFileField'
import { AssistedParse } from '../components/AssistedParse'
import { PhotoField } from '../components/PhotoField'
import { PhotoFilters, photoFilterStyle } from '../components/PhotoFilters'
import { Sheet } from '../components/Sheet'
import { ViewsEditor } from '../components/ViewsEditor'
import { useToast } from '../components/Toast'
import { parseEnvelope, type EnvelopeSuggestion } from '../envelope'
import { PATTERN_FIELDS } from '../fields'
import { joinMeta } from '../format'
import { recognizeEnvelope, type OcrWorkerHandle } from '../ocr'
import { extractPdfText, inspectPdf } from '../pdf'
import {
  PDF_PAGES_READ,
  firstTenableText,
  pdfCoverage,
  suggestionFromPdf,
  urlCoverage,
  urlSuggestionToPattern,
  type CaptureSource,
} from '../patternCapture'
import type { AiSuggestion, UrlPatternSuggestion } from '../../shared/model'
import { preparePhoto, type PreparedPhoto } from '../photo'
import { navigate } from '../router'
import type { Pattern } from '../../shared/model'

const PATHS = '/api/patterns'

const STAGE_LABELS: Record<string, string> = {
  'loading tesseract core': 'Loading the reading engine…',
  'loading language traineddata': 'Loading the English model…',
  'initializing api': 'Preparing the reader…',
  'recognizing text': 'Reading the envelope…',
}

type ScanState =
  | { phase: 'reading'; previewUrl: string; progress: number; status: string; source: CaptureSource }
  | {
      phase: 'review'
      previewUrl: string
      suggestion: EnvelopeSuggestion
      text: string
      /** OCR's own confidence, or the coverage of a PDF's fields. */
      confidence: number
      source: CaptureSource
    }
  | {
      /** A URL: no preview image, and a suggestion of the URL's own shape. */
      phase: 'url'
      url: string
      suggestion: UrlPatternSuggestion | null
      isPdf: boolean
      confidence: number
    }

type ReviewScan = Extract<ScanState, { phase: 'review' }>
type UrlScan = Extract<ScanState, { phase: 'url' }>

function ScanPreview({ scan }: { scan: ReviewScan }) {
  return (
    <div className="scan-preview">
      <img src={scan.previewUrl} alt={scan.source === 'pdf' ? "The pattern's first page" : 'The pattern envelope'} />
      <p className="muted small">
        {scan.source === 'pdf'
          ? 'Read on this device. The PDF stays on your instance.'
          : 'Read on this device. The photo becomes the cover.'}
      </p>
    </div>
  )
}

/** The URL path (v2-plan §19): a pasted address, read on the server. */
function UrlSheet({
  initialUrl,
  onCancel,
  onRead,
}: {
  initialUrl: string
  onCancel: () => void
  onRead: (result: { url: string; isPdf: boolean; suggestion: UrlPatternSuggestion | null }) => void
}) {
  const [url, setUrl] = useState(initialUrl)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const read = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await api<{ url: string; isPdf: boolean; suggestion: UrlPatternSuggestion | null }>(
        `/api/import/url?url=${encodeURIComponent(url)}`,
      )
      onRead(result)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not read that address.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet title="Read a pattern page" onClose={onCancel}>
      <p className="muted small" style={{ marginTop: 0 }}>
        The address is read on your instance. Nothing is saved until you confirm.
      </p>
      <label className="field">
        <span className="label">Pattern page</span>
        <input
          type="url"
          inputMode="url"
          autoCapitalize="none"
          placeholder="https://…"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
      </label>
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="button" className="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="button primary" onClick={() => void read()} disabled={busy || url.trim() === ''}>
          {busy ? 'Reading…' : 'Read it'}
        </button>
      </div>
    </Sheet>
  )
}

function UrlDetails({ scan }: { scan: UrlScan }) {
  const coverage = Math.round(scan.confidence)
  return (
    <div className="scan-details">
      <p className={coverage < 65 ? 'warn-line' : 'muted'}>
        {scan.isPdf
          ? 'That address serves a PDF. It will be kept as the pattern’s file.'
          : `Read ${coverage}% of the form from the page. Check every field before saving.`}
      </p>
      <p className="muted small">
        From <span className="mono">{scan.url}</span>
      </p>
    </div>
  )
}

function ScanDetails({ scan }: { scan: ReviewScan }) {
  const confidence = Math.round(scan.confidence)
  const low = confidence < 65
  return (
    <div className="scan-details">
      <p className={low ? 'warn-line' : 'muted'}>
        {scan.source === 'pdf'
          ? `Read ${confidence}% of the form from the PDF's text. Check every field before saving.`
          : low
            ? `Low confidence (${confidence}%). Check every field before saving.`
            : `Read with ${confidence}% confidence.`}
      </p>
      {scan.suggestion.views.length > 0 && (
        <p className="muted">
          Views detected: {scan.suggestion.views.join(', ')}. They will be created with the pattern.
        </p>
      )}
      <details>
        <summary>Text read</summary>
        <pre className="scan-text">{scan.text.trim() || 'No text was found.'}</pre>
      </details>
    </div>
  )
}

export function PatternsScreen() {
  const { items, error, reload } = useCollection<Pattern>(PATHS)
  const toast = useToast()
  const [sheet, setSheet] = useState<
    { mode: 'create' } | { mode: 'edit'; id: string } | { mode: 'scan' } | { mode: 'url' } | null
  >(null)
  const [scan, setScan] = useState<ScanState | null>(null)
  const [urlInput, setUrlInput] = useState('')
  // Assisted parsing is off by default, and this is null unless the person
  // turned it on in Settings — so the entry point is *absent*, not hidden
  // (v2-plan §20).
  const [assistedOn, setAssistedOn] = useState(false)
  const [assisted, setAssisted] = useState<{ text?: string; imageDataUrl?: string } | null>(null)
  const [scanError, setScanError] = useState<string | null>(null)
  const scanInputRef = useRef<HTMLInputElement>(null)
  const pdfInputRef = useRef<HTMLInputElement>(null)
  const scanRun = useRef(0)
  const scanWorker = useRef<OcrWorkerHandle | null>(null)
  const scanPreview = useRef<string | null>(null)
  // The cover photo: held while creating, uploaded once the pattern exists.
  const [pendingPhoto, setPendingPhoto] = useState<File | null>(null)
  const [pendingPrepared, setPendingPrepared] = useState<PreparedPhoto | null>(null)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const photoInputRef = useRef<HTMLInputElement>(null)
  const photoTargetRef = useRef<string | null>(null)
  // The PDF: the artifact the record was made from, kept as the owned file.
  const [pendingPdf, setPendingPdf] = useState<{
    file: File
    pageCount: number | null
    thumbnail: Blob | null
    thumbnailWidthPx: number
    thumbnailHeightPx: number
  } | null>(null)

  const editRecord = sheet?.mode === 'edit' ? (items?.find((item) => item.id === sheet.id) ?? null) : null
  const record =
    sheet?.mode === 'scan' && scan?.phase === 'review'
      ? scan.suggestion
      : sheet?.mode === 'scan' && scan?.phase === 'url' && scan.suggestion
        ? urlSuggestionToPattern(scan.suggestion)
        : editRecord

  const closeScan = (): void => {
    if (scanPreview.current) {
      URL.revokeObjectURL(scanPreview.current)
      scanPreview.current = null
    }
    setScan(null)
    setSheet(null)
    setPendingPdf(null)
  }

  const cancelScan = (): void => {
    scanRun.current += 1
    void scanWorker.current?.terminate().catch(() => undefined)
    scanWorker.current = null
    closeScan()
  }

  const openScan = (): void => {
    setScanError(null)
    scanInputRef.current?.click()
  }

  const openPdf = (): void => {
    setScanError(null)
    pdfInputRef.current?.click()
  }

  const openUrl = (): void => {
    setScanError(null)
    setUrlInput('')
    setSheet({ mode: 'url' })
  }

  // Ask the settings whether assisted parsing is on. Until it answers, the
  // entry point does not exist.
  useEffect(() => {
    let cancelled = false
    api<{ enabled: boolean }>('/api/ai/settings')
      .then((settings) => {
        if (!cancelled) setAssistedOn(settings.enabled)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  /** A photo of the pattern: read for the form, and kept as the cover. */
  const onScanFile = async (file: File | null): Promise<void> => {
    if (!file) return
    setScanError(null)
    const run = ++scanRun.current
    try {
      const prepared = await preparePhoto(file)
      const previewUrl = URL.createObjectURL(prepared.blob)
      scanPreview.current = previewUrl
      setScan({ phase: 'reading', previewUrl, progress: 0, status: 'loading tesseract core', source: 'photo' })

      const result = await recognizeEnvelope(prepared.blob, {
        onProgress: (status, progress) => {
          if (run !== scanRun.current) return
          setScan((current) => (current?.phase === 'reading' ? { ...current, status, progress } : current))
        },
        onWorker: (worker) => {
          if (run === scanRun.current) scanWorker.current = worker
        },
      })

      if (run !== scanRun.current) return
      const suggestion = parseEnvelope(result.text)
      // The photo that produced the record is kept: it becomes the cover.
      setPendingPrepared(prepared)
      setPendingPhoto(file)
      setScan({
        phase: 'review',
        previewUrl,
        suggestion,
        text: result.text,
        confidence: result.confidence,
        source: 'photo',
      })
      setSheet({ mode: 'scan' })
    } catch (caught) {
      if (run !== scanRun.current) return
      setScanError(caught instanceof Error ? caught.message : 'Could not read that envelope.')
      closeScan()
    } finally {
      if (run === scanRun.current) scanWorker.current = null
    }
  }

  /**
   * A PDF: its own text fills the form and the file itself is the artifact —
   * the pattern's owned PDF, with its page count and a first-page thumbnail.
   */
  const onPdfFile = async (file: File | null): Promise<void> => {
    if (!file) return
    setScanError(null)
    const run = ++scanRun.current
    try {
      // pdf.js **transfers** the buffer it reads, which detaches it — so each
      // reader gets its own copy. Sharing one buffer fails on the second read
      // with "ArrayBuffer at index 0 is already detached".
      const [pages, inspection] = await Promise.all([
        extractPdfText(await file.arrayBuffer(), PDF_PAGES_READ),
        inspectPdf(await file.arrayBuffer()),
      ])
      if (run !== scanRun.current) return

      const text = firstTenableText(pages)
      const suggestion = suggestionFromPdf(text)
      const previewUrl = inspection.thumbnail ? URL.createObjectURL(inspection.thumbnail) : URL.createObjectURL(file)
      scanPreview.current = previewUrl
      setPendingPdf({
        file,
        pageCount: inspection.pageCount,
        thumbnail: inspection.thumbnail,
        thumbnailWidthPx: inspection.thumbnailWidthPx,
        thumbnailHeightPx: inspection.thumbnailHeightPx,
      })
      setScan({
        phase: 'review',
        previewUrl,
        suggestion,
        text,
        confidence: pdfCoverage(suggestion),
        source: 'pdf',
      })
      setSheet({ mode: 'scan' })
    } catch (caught) {
      if (run !== scanRun.current) return
      setScanError(caught instanceof Error ? caught.message : 'Could not read that PDF.')
      closeScan()
    }
  }

  const requestPhoto = (entityId: string | null): void => {
    photoTargetRef.current = entityId
    setPhotoError(null)
    photoInputRef.current?.click()
  }

  const onPhotoChosen = async (file: File | null): Promise<void> => {
    if (!file) return
    const target = photoTargetRef.current
    if (!target) {
      // Creating: hold it until the pattern exists to attach it to.
      setPendingPhoto(file)
      setPendingPrepared(null)
      return
    }
    setPhotoError(null)
    try {
      const prepared = await preparePhoto(file)
      await uploadPhoto('pattern', target, prepared.blob, prepared.widthPx, prepared.heightPx)
      await reload()
    } catch (caught) {
      setPhotoError(caught instanceof Error ? caught.message : 'Could not add the photo.')
    }
  }

  const save = async (values: Record<string, unknown>): Promise<void> => {
    if (sheet?.mode === 'edit') {
      await api(`${PATHS}/${sheet.id}`, { method: 'PUT', body: values })
      await reload()
      return
    }

    if (sheet?.mode === 'scan') {
      const created = await api<Pattern>(PATHS, { method: 'POST', body: values })
      const views = scan?.phase === 'review' ? scan.suggestion.views : []
      if (views.length > 0) {
        try {
          for (const label of views) {
            await api(`${PATHS}/${created.id}/views`, { method: 'POST', body: { label, description: null } })
          }
        } catch {
          toast({ message: 'Pattern saved, but its views could not be added. Add them by hand.' })
        }
      }
      // The artifact the record was made from is kept: the photo as the cover,
      // the PDF as the owned file. A failure here leaves a complete pattern and
      // says so — the file can be attached from the pattern afterwards.
      try {
        if (scan?.phase === 'url' && scan.isPdf) {
          // The PDF's bytes come back through the guarded server route — the
          // browser never fetches a pasted address itself.
          const response = await fetch(`/api/import/url/file?url=${encodeURIComponent(scan.url)}`, {
            credentials: 'same-origin',
          })
          if (!response.ok) throw new Error('That PDF could not be read.')
          const bytes = new Uint8Array(await response.arrayBuffer())
          const file = new File([bytes], 'pattern.pdf', { type: 'application/pdf' })
          const inspection = await inspectPdf(bytes.buffer)
          const uploaded = await uploadPatternFile(created.id, file, inspection.pageCount)
          if (inspection.thumbnail) {
            await uploadPatternThumbnail(
              created.id,
              uploaded.id,
              inspection.thumbnail,
              inspection.thumbnailWidthPx,
              inspection.thumbnailHeightPx,
            )
          }
        } else if (pendingPdf) {
          const uploaded = await uploadPatternFile(created.id, pendingPdf.file, pendingPdf.pageCount)
          if (pendingPdf.thumbnail) {
            await uploadPatternThumbnail(
              created.id,
              uploaded.id,
              pendingPdf.thumbnail,
              pendingPdf.thumbnailWidthPx,
              pendingPdf.thumbnailHeightPx,
            )
          }
        } else if (pendingPrepared) {
          await uploadPhoto('pattern', created.id, pendingPrepared.blob, pendingPrepared.widthPx, pendingPrepared.heightPx)
        }
      } catch {
        toast({
          message: pendingPdf
            ? 'Pattern saved, but the PDF did not upload. Attach it from the pattern.'
            : 'Pattern saved, but the cover did not upload. Add it from the pattern.',
        })
      }
      setPendingPrepared(null)
      setPendingPhoto(null)
      setPendingPdf(null)
      await reload()
      return
    }

    const created = await api<{ id: string }>(PATHS, { method: 'POST', body: values })
    const prepared = pendingPrepared ?? (pendingPhoto ? await preparePhoto(pendingPhoto) : null)
    if (prepared) {
      await uploadPhoto('pattern', created.id, prepared.blob, prepared.widthPx, prepared.heightPx)
      setPendingPhoto(null)
      setPendingPrepared(null)
    }
    await reload()
  }

  const remove = async (): Promise<void> => {
    if (sheet?.mode !== 'edit') return
    await api(`${PATHS}/${sheet.id}`, { method: 'DELETE' })
    await reload()
    toast({ message: 'Pattern deleted.' })
  }

  const closeSheet = (): void => {
    if (sheet?.mode === 'scan') closeScan()
    else setSheet(null)
  }

  const title =
    sheet?.mode === 'edit'
      ? 'Edit pattern'
      : sheet?.mode === 'url'
        ? 'Read a pattern page'
        : sheet?.mode === 'scan'
          ? scan?.phase === 'url'
            ? 'Review the page'
            : scan?.source === 'pdf'
              ? 'Review the PDF'
              : 'Review the envelope'
          : 'New pattern'

  return (
    <>
      <PhotoFilters photos={(items ?? []).flatMap((pattern) => pattern.photos)} />
      {error && <p className="error">{error}</p>}
      {scanError && <p className="error">{scanError}</p>}

      {items === null ? (
        <p className="empty">Loading…</p>
      ) : items.length === 0 ? (
        <div className="empty">
          <p>No patterns yet.</p>
          <button type="button" className="button primary" onClick={openScan}>
            Take a photo
          </button>
          <button type="button" className="button" onClick={openPdf}>
            Choose a PDF
          </button>
          <button type="button" className="button" onClick={openUrl}>
            From a URL
          </button>
          {assistedOn && (
            <button type="button" className="button" onClick={() => setAssisted({})}>
              Ask a model
            </button>
          )}
          <button type="button" className="button" onClick={() => setSheet({ mode: 'create' })}>
            Add one by hand
          </button>
        </div>
      ) : (
        <>
          <div className="scan-actions">
            <button type="button" className="button" onClick={openScan}>
              Take a photo
            </button>
            <button type="button" className="button" onClick={openPdf}>
              Choose a PDF
            </button>
            <button type="button" className="button" onClick={openUrl}>
              From a URL
            </button>
            {assistedOn && (
              <button type="button" className="button" onClick={() => setAssisted({})}>
                Ask a model
              </button>
            )}
            <span className="muted small">Reads on this device.</span>
          </div>
          <div className="card">
            {items.map((pattern) => (
              <button
                type="button"
                className="row"
                key={pattern.id}
                onClick={() => navigate('patterns', pattern.id)}
              >
                {pattern.photos[0] ? (
                  <img
                    className="swatch"
                    src={photoUrl(pattern.photos[0].entityType, pattern.photos[0].entityId, pattern.photos[0].id)}
                    alt=""
                    width={44}
                    height={44}
                    style={photoFilterStyle(pattern.photos[0])}
                  />
                ) : pattern.files[0]?.thumbnail ? (
                  // Only when there is one: a PDF may be stored without a
                  // thumbnail, and asking for it anyway is a 404 in the row.
                  <img
                    className="swatch"
                    src={patternThumbnailUrl(pattern.id, pattern.files[0].id)}
                    alt=""
                    width={44}
                    height={44}
                  />
                ) : (
                  <span className="swatch" aria-hidden="true">
                    {pattern.name.slice(0, 2)}
                  </span>
                )}
                <span className="body">
                  <span className="title">{pattern.name}</span>
                  <span className="meta">
                    {joinMeta([
                      pattern.brand,
                      pattern.number,
                      pattern.category,
                      pattern.sizeMin && `size ${pattern.sizeMin}${pattern.sizeMax ? `–${pattern.sizeMax}` : ''}`,
                      pattern.files.length > 0 &&
                        `PDF${pattern.files.length > 1 ? ` ×${pattern.files.length}` : pattern.files[0]?.pageCount ? ` · ${pattern.files[0]?.pageCount} pp` : ''}`,
                      pattern.tags.length > 0 && pattern.tags.map((tag) => `#${tag}`).join(' '),
                    ]) || 'No details yet'}
                  </span>
                </span>
                <span className="right">
                  {pattern.triedAndTrue ? 'TNT' : pattern.format ?? '—'}
                  <span className="sub">
                    {pattern.views.length > 0
                      ? `${pattern.views.length} view${pattern.views.length === 1 ? '' : 's'}`
                      : 'no views'}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </>
      )}

      {items !== null && items.length > 0 && (
        <button type="button" className="fab" onClick={() => setSheet({ mode: 'create' })}>
          Add pattern
        </button>
      )}

      <input
        ref={scanInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        style={{ display: 'none' }}
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null
          event.target.value = ''
          void onScanFile(file)
        }}
      />

      <input
        ref={pdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        style={{ display: 'none' }}
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null
          event.target.value = ''
          void onPdfFile(file)
        }}
      />

      {scan?.phase === 'reading' && (
        <Sheet title={scan.source === 'pdf' ? 'Reading the PDF' : 'Reading the envelope'} onClose={cancelScan}>
          <div className="scan-progress">
            <img src={scan.previewUrl} alt="" />
            <p className="scan-stage">{STAGE_LABELS[scan.status] ?? 'Reading…'}</p>
            <div
              className="meter"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(scan.progress * 100)}
            >
              <div className="remaining" style={{ width: `${Math.round(scan.progress * 100)}%` }} />
            </div>
            <p className="muted small">This runs on your device. Nothing is uploaded until you save.</p>
            <button type="button" className="button" onClick={cancelScan}>
              Cancel
            </button>
          </div>
        </Sheet>
      )}

      {assisted && (
        <AssistedParse
          text={assisted.text}
          imageDataUrl={assisted.imageDataUrl}
          onClose={() => setAssisted(null)}
          onSuggestion={(suggestion: AiSuggestion) => {
            setAssisted(null)
            setScan({
              phase: 'review',
              previewUrl: '',
              suggestion: {
                brand: suggestion.brand,
                number: suggestion.number,
                name: suggestion.name,
                sizeMin: suggestion.sizeMin,
                sizeMax: suggestion.sizeMax,
                format: 'other',
                category: suggestion.category,
                views: [],
              },
              text: suggestion.notes ?? '',
              confidence: 100,
              source: 'photo',
            })
            setSheet({ mode: 'scan' })
          }}
        />
      )}

      {sheet?.mode === 'url' && (
        <UrlSheet
          initialUrl={urlInput}
          onCancel={() => setSheet(null)}
          onRead={(result) => {
            setScan({
              phase: 'url',
              url: result.url,
              isPdf: result.isPdf,
              suggestion: result.suggestion,
              confidence: result.suggestion ? urlCoverage(result.suggestion) : 0,
            })
            setSheet({ mode: 'scan' })
          }}
        />
      )}

      {sheet && sheet.mode !== 'url' && (
        <EntitySheet
          key={sheet.mode === 'edit' ? sheet.id : sheet.mode === 'scan' ? 'scan' : 'new'}
          title={title}
          fields={PATTERN_FIELDS}
          record={record as Record<string, unknown> | null}
          onSave={save}
          onDelete={sheet.mode === 'edit' ? remove : undefined}
          onClose={closeSheet}
          leading={
            sheet.mode === 'scan' && scan?.phase === 'review' ? <ScanPreview scan={scan} /> : undefined
          }
        >
          {sheet.mode === 'edit' && editRecord ? (
            <>
              <PatternFileField
                patternId={sheet.id}
                patternName={editRecord.name}
                files={editRecord.files}
                onChanged={() => void reload()}
              />
              <ViewsEditor pattern={editRecord} onChanged={() => void reload()} />
            </>
          ) : sheet.mode === 'scan' && scan?.phase === 'review' ? (
            <ScanDetails scan={scan} />
          ) : sheet.mode === 'scan' && scan?.phase === 'url' ? (
            <UrlDetails scan={scan} />
          ) : (
            <p className="muted">Save the pattern, then add its views, yardage and PDF.</p>
          )}
        </EntitySheet>
      )}
    </>
  )
}
