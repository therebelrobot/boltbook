import { useState } from 'react'
import { api } from '../api'
import type { Pattern, PatternStep } from '../../shared/model'

/** One step: an optional section title, the text, and where it sits in the list. */
function StepRow({
  patternId,
  step,
  first,
  last,
  onChanged,
}: {
  patternId: string
  step: PatternStep
  first: boolean
  last: boolean
  onChanged: () => void
}) {
  const [title, setTitle] = useState(step.title ?? '')
  const [text, setText] = useState(step.text)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async (): Promise<void> => {
    const nextTitle = title.trim() === '' ? null : title.trim()
    const nextText = text.trim()
    if (nextText === '') {
      setError('A step needs its text.')
      return
    }
    if (nextTitle === step.title && nextText === step.text) return
    setError(null)
    setBusy(true)
    try {
      await api(`/api/patterns/${patternId}/steps/${step.id}`, {
        method: 'PUT',
        body: { title: nextTitle, text: nextText },
      })
      onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the step.')
    } finally {
      setBusy(false)
    }
  }

  const move = async (direction: 'up' | 'down'): Promise<void> => {
    setError(null)
    setBusy(true)
    try {
      await api(`/api/patterns/${patternId}/steps/${step.id}/move`, { method: 'POST', body: { direction } })
      onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not move the step.')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    setError(null)
    setBusy(true)
    try {
      await api(`/api/patterns/${patternId}/steps/${step.id}`, { method: 'DELETE' })
      onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not remove the step.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="instruction-row">
      <div className="instruction-head">
        <span className="instruction-number">{step.position + 1}</span>
        <div className="instruction-move">
          <button type="button" className="button plain" disabled={busy || first} onClick={() => void move('up')} aria-label="Move step up">
            ↑
          </button>
          <button type="button" className="button plain" disabled={busy || last} onClick={() => void move('down')} aria-label="Move step down">
            ↓
          </button>
          <button type="button" className="button plain danger" disabled={busy} onClick={() => void remove()}>
            Remove
          </button>
        </div>
      </div>
      <label className="field">
        <span className="label">Section title (optional)</span>
        <input value={title} placeholder="Cutting" onChange={(event) => setTitle(event.target.value)} onBlur={() => void save()} />
      </label>
      <label className="field">
        <span className="label">Step</span>
        <textarea rows={3} value={text} onChange={(event) => setText(event.target.value)} onBlur={() => void save()} />
      </label>
      {error && <p className="error">{error}</p>}
    </li>
  )
}

/** The pattern's ordered instructions — edited in place, one step at a time. */
export function InstructionsEditor({ pattern, onChanged }: { pattern: Pattern; onChanged: () => void }) {
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const addStep = async (): Promise<void> => {
    const nextText = text.trim()
    if (nextText === '') {
      setError('A step needs its text.')
      return
    }
    setError(null)
    setBusy(true)
    try {
      await api(`/api/patterns/${pattern.id}/steps`, {
        method: 'POST',
        body: { title: title.trim() === '' ? null : title.trim(), text: nextText },
      })
      setTitle('')
      setText('')
      onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not add the step.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="instructions-editor">
      {pattern.steps.length === 0 && <p className="muted">No steps yet. Add the first one you follow.</p>}
      <ol className="instruction-list">
        {pattern.steps.map((step, index) => (
          <StepRow
            key={step.id}
            patternId={pattern.id}
            step={step}
            first={index === 0}
            last={index === pattern.steps.length - 1}
            onChanged={onChanged}
          />
        ))}
      </ol>

      <div className="instruction-add">
        <label className="field">
          <span className="label">Add a step — section title (optional)</span>
          <input value={title} placeholder="Finishing" onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label className="field">
          <span className="label">Step</span>
          <textarea rows={3} value={text} onChange={(event) => setText(event.target.value)} />
        </label>
        {error && <p className="error">{error}</p>}
        <button type="button" className="button" disabled={busy} onClick={() => void addStep()}>
          Add step
        </button>
      </div>
    </div>
  )
}

/** The read-only form: numbered steps in order, with a heading where the title changes. */
export function InstructionSteps({ steps }: { steps: PatternStep[] }) {
  if (steps.length === 0) return null
  return (
    <section className="instruction-steps">
      <ol>
        {steps.map((step, index) => {
          const previous = index > 0 ? steps[index - 1]! : null
          const startsSection = step.title !== null && step.title !== previous?.title
          return (
            <li key={step.id}>
              {startsSection && <h4>{step.title}</h4>}
              <p>
                <span className="instruction-number">{index + 1}</span>
                {step.text}
              </p>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
