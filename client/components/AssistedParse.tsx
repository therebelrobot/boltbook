import { useEffect, useState } from 'react'
import { api } from '../api'
import { Sheet } from './Sheet'
import type { AiSuggestion } from '../../shared/model'

/**
 * Assisted parsing from the patterns screen (v2-plan §20).
 *
 * The entry point exists **only** while assisted import is on — turning it off
 * removes it, rather than hiding it one level deeper. Nothing about a model
 * appears in the chrome until then.
 *
 * Before anything is sent, the sheet says **which endpoint** will be called and
 * shows the text that would go. A person confirms; only then does anything
 * leave the box.
 */
export function AssistedParse({
  text,
  imageDataUrl,
  onClose,
  onSuggestion,
}: {
  /** The text that would be sent, shown to the person before it goes. */
  text?: string
  imageDataUrl?: string
  onClose: () => void
  onSuggestion: (suggestion: AiSuggestion) => void
}) {
  const [endpoint, setEndpoint] = useState<string | null>(null)
  const [pasted, setPasted] = useState(text ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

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

  const send = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await api<{ suggestion: AiSuggestion }>('/api/ai/suggest', {
        method: 'POST',
        body: { text: pasted, imageDataUrl },
      })
      onSuggestion(result.suggestion)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The model could not be reached.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet title="Read it with a model" onClose={onClose}>
      <p className="muted small" style={{ marginTop: 0 }}>
        This sends what is below to <span className="mono">{endpoint ?? 'the endpoint in Settings'}</span>.
        Nothing else leaves your instance, and nothing is saved until you review it.
      </p>

      {imageDataUrl !== undefined ? (
        <p className="muted small">And one photo, downscaled.</p>
      ) : (
        <label className="field" htmlFor="assisted-text">
          <span className="label">Text to read</span>
          <textarea
            id="assisted-text"
            value={pasted}
            onChange={(event) => setPasted(event.target.value)}
            placeholder="Paste the page, or what the pattern says…"
          />
        </label>
      )}

      {error && <p className="error">{error}</p>}

      <div className="actions">
        <button type="button" className="button" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button
          type="button"
          className="button primary"
          onClick={() => void send()}
          disabled={busy || pasted.trim() === ''}
        >
          {busy ? 'Sending…' : 'Send it'}
        </button>
      </div>
    </Sheet>
  )
}
