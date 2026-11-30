import { useEffect, useState } from 'react'
import { api } from '../api'

/**
 * Assisted import (v2-plan §20).
 *
 * **Not a headline, and never on by default.** Nothing in the app mentions it
 * until the person turns it on here, and turning it off removes the entry
 * points again rather than hiding them one level deeper. No badge, no model
 * name in the chrome, no telemetry.
 *
 * The **key is not asked for here**: it is read from `BOLTBOOK_AI_KEY` or a
 * `0600` file on the server, so it is in no database, no backup and no export.
 * This section says whether one is set, and nothing more.
 */
export interface AiSettings {
  enabled: boolean
  baseUrl: string | null
  model: string | null
  keyPresent: boolean
}

export function AssistedImport() {
  const [settings, setSettings] = useState<AiSettings | null>(null)
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    api<AiSettings>('/api/ai/settings')
      .then((result) => {
        if (cancelled) return
        setSettings(result)
        setBaseUrl(result.baseUrl ?? '')
        setModel(result.model ?? '')
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const save = async (enabled: boolean): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const result = await api<AiSettings>('/api/ai/settings', {
        method: 'PUT',
        body: { enabled, baseUrl: baseUrl.trim() === '' ? null : baseUrl.trim(), model: model.trim() === '' ? null : model.trim() },
      })
      setSettings(result)
      setNote(enabled ? 'Assisted import and extraction is on.' : 'Assisted import and extraction is off.')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save that.')
    } finally {
      setBusy(false)
    }
  }

  if (settings === null) return null

  if (!settings.enabled) {
    return (
      <div className="assisted">
        <h3 style={{ fontSize: '0.9375rem', marginTop: '1.25rem' }}>Assisted import and extraction</h3>
        <p className="muted" style={{ marginTop: 0 }}>
          Read a pattern, or a PDF's instructions, with a model you supply. Off by default; nothing in the app
          mentions it until you turn it on.
        </p>
        <button type="button" className="button" disabled={busy} onClick={() => void save(true)}>
          Turn on assisted import and extraction…
        </button>
        {error && <p className="error">{error}</p>}
        {note && <p className="muted">{note}</p>}
      </div>
    )
  }

  return (
    <div className="assisted">
      <h3 style={{ fontSize: '0.9375rem', marginTop: '1.25rem' }}>Assisted import and extraction</h3>
      <p className="muted" style={{ marginTop: 0 }}>
        Text, a photo, or a PDF's extracted instructions that you choose is sent to the endpoint below, and
        nothing else leaves your instance. A local model keeps everything here.
      </p>
      <label className="field" htmlFor="ai-base-url">
        <span className="label">Endpoint</span>
        <input
          id="ai-base-url"
          type="url"
          autoCapitalize="none"
          placeholder="http://127.0.0.1:11434"
          value={baseUrl}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
      </label>
      <label className="field" htmlFor="ai-model">
        <span className="label">Model</span>
        <input
          id="ai-model"
          type="text"
          placeholder="the model name your endpoint serves"
          value={model}
          onChange={(event) => setModel(event.target.value)}
        />
      </label>
      <p className="muted small">
        {settings.keyPresent
          ? 'An API key is set on the server.'
          : 'No API key is set on the server — set BOLTBOOK_AI_KEY, or BOLTBOOK_AI_KEY_FILE pointing at a file with mode 600.'}
      </p>
      <div className="inline-actions">
        <button type="button" className="button" disabled={busy} onClick={() => void save(true)}>
          Save
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => void save(false)}>
          Turn off
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {note && <p className="muted">{note}</p>}
    </div>
  )
}
