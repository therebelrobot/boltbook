import { useEffect, useState } from 'react'
import { api, patternFileUrl } from '../api'
import { extractPdfText, fetchPdfBytes } from '../pdf'
import { Sheet } from './Sheet'
import type { AiStepSuggestion, PatternFile } from '../../shared/model'

/** Instructions can run past the first pages; this is still a bounded read. */
const STEP_PAGES_READ = 30
const STEP_TEXT_LIMIT = 20_000
const MAX_REVIEW_STEPS = 200

interface DraftStep {
  key: string
  title: string
  text: string
}

let draftKey = 0
const nextDraftKey = (): string => `draft-${draftKey++}`

interface AssistedStepsProps {
  patternId: string
  files: PatternFile[]
  existingStepCount: number
  onClose: () => void
  /** Called after the reviewed steps have been written. */
  onAdded: () => void
}

/**
 * Extract a pattern PDF's instructions into the step list, with the person's
 * own model (v2-plan §20). The PDF is read locally; only the text below leaves
 * the instance, and nothing is written until the reviewed steps are added.
 */
export function AssistedSteps({ patternId, files, existingStepCount, onClose, onAdded }: AssistedStepsProps) {
  const [endpoint, setEndpoint] = useState<string | null>(null)
  const [fileId, setFileId] = useState(files[0]?.id ?? '')
  const [text, setText] = useState('')
  const [reading, setReading] = useState(false)
  const [sending, setSending] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<DraftStep[] | null>(null)

  useEffect(() => {
    let cancelled = false
    api<{ baseUrl: string | null }>('/api/ai/settings')
      .then((settings) => {
        if (!cancelled) setEndpoint(settings.baseUrl)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const read = async (): Promise<void> => {
    setReading(true)
    setError(null)
    try {
      const file = files.find((entry) => entry.id === fileId) ?? files[0]
      if (!file) throw new Error('No PDF is attached to this pattern.')
      const data = await fetchPdfBytes(patternFileUrl(patternId, file.id))
      const pages = await extractPdfText(data, STEP_PAGES_READ)
      const joined = pages.join('\n\n').trim()
      if (joined === '') {
        setText('')
        setError('This PDF has no text layer — it is a scan. There is nothing to send.')
        return
      }
      setText(joined.slice(0, STEP_TEXT_LIMIT))
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not read that PDF.')
    } finally {
      setReading(false)
    }
  }

  const send = async (): Promise<void> => {
    setSending(true)
    setError(null)
    try {
      const result = await api<{ suggestion: AiStepSuggestion }>('/api/ai/steps', {
        method: 'POST',
        body: { text },
      })
      setDrafts(
        result.suggestion.steps.slice(0, MAX_REVIEW_STEPS).map((step) => ({
          key: nextDraftKey(),
          title: step.title ?? '',
          text: step.text,
        })),
      )
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The model could not be reached.')
    } finally {
      setSending(false)
    }
  }

  const save = async (): Promise<void> => {
    if (!drafts) return
    const usable = drafts.filter((draft) => draft.text.trim() !== '')
    if (usable.length === 0) return
    setSaving(true)
    setError(null)
    let added = 0
    try {
      for (const draft of usable) {
        await api(`/api/patterns/${patternId}/steps`, {
          method: 'POST',
          body: { title: draft.title.trim() === '' ? null : draft.title.trim(), text: draft.text.trim() },
        })
        added += 1
      }
      onAdded()
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : 'Could not add the steps.'
      setError(added > 0 ? `Added ${added} of ${usable.length} steps; the rest failed. ${message}` : message)
    } finally {
      setSaving(false)
    }
  }

  const updateDraft = (key: string, patch: Partial<Pick<DraftStep, 'title' | 'text'>>): void => {
    setDrafts((current) => current?.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)) ?? current)
  }

  const removeDraft = (key: string): void => {
    setDrafts((current) => current?.filter((draft) => draft.key !== key) ?? current)
  }

  const usableCount = drafts?.filter((draft) => draft.text.trim() !== '').length ?? 0

  return (
    <Sheet title="Extract steps from a PDF" onClose={onClose}>
      <p className="muted small" style={{ marginTop: 0 }}>
        The PDF is read on your device. Only the text below is sent to{' '}
        <span className="mono">{endpoint ?? 'the endpoint in Settings'}</span>; nothing is saved until you review the
        steps.
      </p>

      {drafts === null ? (
        <>
          {files.length > 1 && (
            <label className="field" htmlFor="assisted-steps-file">
              <span className="label">Which PDF</span>
              <select id="assisted-steps-file" value={fileId} onChange={(event) => setFileId(event.target.value)}>
                {files.map((file) => (
                  <option key={file.id} value={file.id}>
                    {file.filename}
                  </option>
                ))}
              </select>
            </label>
          )}

          {text === '' ? (
            <button type="button" className="button" disabled={reading} onClick={() => void read()}>
              {reading ? 'Reading the PDF…' : 'Read the PDF'}
            </button>
          ) : (
            <>
              <label className="field" htmlFor="assisted-steps-text">
                <span className="label">Text to send</span>
                <textarea
                  id="assisted-steps-text"
                  rows={10}
                  maxLength={STEP_TEXT_LIMIT}
                  value={text}
                  onChange={(event) => setText(event.target.value)}
                />
              </label>
              <p className="muted small">
                {text.length.toLocaleString()} characters. First {STEP_PAGES_READ} pages, at most{' '}
                {STEP_TEXT_LIMIT.toLocaleString()} characters.
              </p>
              <button type="button" className="button plain" disabled={reading} onClick={() => void read()}>
                {reading ? 'Reading the PDF…' : 'Read the PDF again'}
              </button>
            </>
          )}

          {error && <p className="error">{error}</p>}

          <div className="actions">
            <button type="button" className="button" onClick={onClose} disabled={sending}>
              Cancel
            </button>
            <button
              type="button"
              className="button primary"
              onClick={() => void send()}
              disabled={sending || text.trim() === ''}
            >
              {sending ? 'Sending…' : 'Send the text'}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            {drafts.length === 0
              ? 'The model did not find any steps in that text.'
              : `The model suggested ${drafts.length} step${drafts.length === 1 ? '' : 's'}. Edit or remove any before adding them.${
                  existingStepCount > 0
                    ? ` They will be added after the ${existingStepCount} existing step${existingStepCount === 1 ? '' : 's'}.`
                    : ''
                }`}
          </p>

          {drafts.map((draft, index) => (
            <div className="assisted-step" key={draft.key}>
              <div className="section-head">
                <span className="label">Step {index + 1}</span>
                <button type="button" className="button plain danger" disabled={saving} onClick={() => removeDraft(draft.key)}>
                  Remove
                </button>
              </div>
              <label className="field">
                <span className="label">Section title (optional)</span>
                <input value={draft.title} onChange={(event) => updateDraft(draft.key, { title: event.target.value })} />
              </label>
              <label className="field">
                <span className="label">Step</span>
                <textarea
                  rows={3}
                  value={draft.text}
                  onChange={(event) => updateDraft(draft.key, { text: event.target.value })}
                />
              </label>
            </div>
          ))}

          {error && <p className="error">{error}</p>}

          <div className="actions">
            <button type="button" className="button" onClick={() => setDrafts(null)} disabled={saving}>
              Back
            </button>
            <button
              type="button"
              className="button primary"
              onClick={() => void save()}
              disabled={saving || usableCount === 0}
            >
              {saving ? 'Adding…' : `Add ${usableCount} step${usableCount === 1 ? '' : 's'}`}
            </button>
          </div>
        </>
      )}
    </Sheet>
  )
}
