import { useEffect, useRef, useState } from 'react'
import { api, photoUrl, uploadPhoto } from '../api'
import { AssistedSteps } from '../components/AssistedSteps'
import { EntitySheet } from '../components/EntitySheet'
import { InstructionsEditor, InstructionSteps } from '../components/InstructionsEditor'
import { PatternFileField } from '../components/PatternFileField'
import { PhotoField } from '../components/PhotoField'
import { PhotoFilters, photoFilterStyle } from '../components/PhotoFilters'
import { useToast } from '../components/Toast'
import { ViewsEditor } from '../components/ViewsEditor'
import { PATTERN_FIELDS } from '../fields'
import { displayField } from '../formValues'
import { navigate } from '../router'
import { preparePhoto, type PreparedPhoto } from '../photo'
import { formatStored, unitLabel } from '../units'
import { useUnit } from '../unitPreference'
import type { Pattern, PatternView, Photo } from '../../shared/model'

interface PatternDetailScreenProps {
  id: string
}

/**
 * The read-only pattern detail (design brief §3 "lists → detail"). The record's
 * own fields are content; views, instructions and PDFs are managed in place
 * because they are part of the pattern rather than a separate record.
 */
export function PatternDetailScreen({ id }: PatternDetailScreenProps) {
  const { unit } = useUnit()
  const toast = useToast()
  const [pattern, setPattern] = useState<Pattern | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sheet, setSheet] = useState<'edit' | null>(null)
  const [editingViews, setEditingViews] = useState(false)
  const [editingSteps, setEditingSteps] = useState(false)
  const [assistedOn, setAssistedOn] = useState(false)
  const [extractingSteps, setExtractingSteps] = useState(false)
  const [pendingPhoto, setPendingPhoto] = useState<File | null>(null)
  const [pendingPrepared, setPendingPrepared] = useState<PreparedPhoto | null>(null)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const photoInputRef = useRef<HTMLInputElement>(null)

  const reload = async (): Promise<void> => {
    try {
      setPattern(await api<Pattern>(`/api/patterns/${id}`))
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load this pattern.')
    }
  }

  useEffect(() => {
    setPattern(null)
    setError(null)
    void reload()
    // The pattern is addressed by id; nothing else re-fetches it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  // The extraction action exists only while assisted import is on; turning it
  // off removes it rather than hiding it deeper (v2-plan §20).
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

  const requestPhoto = (): void => {
    setPhotoError(null)
    photoInputRef.current?.click()
  }

  const onPhotoChosen = async (file: File | null): Promise<void> => {
    if (!file) return
    setPhotoError(null)
    try {
      const prepared = await preparePhoto(file)
      await uploadPhoto('pattern', id, prepared.blob, prepared.widthPx, prepared.heightPx)
      await reload()
    } catch (caught) {
      setPhotoError(caught instanceof Error ? caught.message : 'Could not add the photo.')
    }
  }

  const save = async (values: Record<string, unknown>): Promise<void> => {
    await api(`/api/patterns/${id}`, { method: 'PUT', body: values })
    const prepared = pendingPrepared ?? (pendingPhoto ? await preparePhoto(pendingPhoto) : null)
    if (prepared) {
      await uploadPhoto('pattern', id, prepared.blob, prepared.widthPx, prepared.heightPx)
      setPendingPhoto(null)
      setPendingPrepared(null)
    }
    await reload()
  }

  const remove = async (): Promise<void> => {
    if (!window.confirm('Delete this pattern, its instructions, views and PDFs?')) return
    await api(`/api/patterns/${id}`, { method: 'DELETE' })
    navigate('patterns')
    toast({ message: 'Pattern deleted.' })
  }

  const back = (): void => {
    if (window.history.length > 1) window.history.back()
    else navigate('patterns')
  }

  if (error) {
    return (
      <>
        <p className="error">{error}</p>
        <button type="button" className="button" onClick={back}>
          Back
        </button>
      </>
    )
  }

  if (pattern === null) return <p className="empty">Loading…</p>

  const photos = pattern.photos
  const tags = pattern.tags

  return (
    <>
      <PhotoFilters photos={photos} />

      {photos.length > 0 && (
        <div className="photo-grid detail-photos">
          {photos.map((photo) => (
            <figure key={photo.id}>
              <img
                src={photoUrl(photo.entityType, photo.entityId, photo.id)}
                alt=""
                width={photo.widthPx ?? undefined}
                height={photo.heightPx ?? undefined}
                style={photoFilterStyle(photo)}
              />
            </figure>
          ))}
        </div>
      )}

      <div className="detail-head">
        <h2>{pattern.name}</h2>
        {tags.length > 0 && <p className="meta tags">{tags.map((tag) => `#${tag}`).join(' ')}</p>}
      </div>

      <dl className="detail-fields">
        {PATTERN_FIELDS.filter((spec) => spec.kind !== 'tags').map((spec) => {
          const shown = displayField(spec, pattern as unknown as Record<string, unknown>, unit)
          if (shown === '' || shown === false) return null
          return (
            <div className="detail-field" key={spec.name}>
              <dt>{spec.label}</dt>
              <dd>
                {spec.name === 'linkUrl' ? (
                  <a href={String(shown)} target="_blank" rel="noopener noreferrer">
                    {String(shown).replace(/^https?:\/\//, '')}
                  </a>
                ) : (
                  <>
                    {typeof shown === 'boolean' ? 'Yes' : shown}
                    {spec.unitKind && <span className="sub"> {unitLabel(spec.unitKind, unit)}</span>}
                  </>
                )}
              </dd>
            </div>
          )
        })}
      </dl>

      <section className="detail-section">
        <div className="section-head">
          <span className="label">Views and yardage</span>
          <button type="button" className="button plain" onClick={() => setEditingViews((open) => !open)}>
            {editingViews ? 'Done' : 'Edit'}
          </button>
        </div>
        {editingViews ? (
          <ViewsEditor pattern={pattern} onChanged={() => void reload()} />
        ) : pattern.views.length === 0 ? (
          <p className="muted">No views yet. A view is one way of cutting the pattern (A, B, C…).</p>
        ) : (
          pattern.views.map((view) => <ViewSummary key={view.id} view={view} unit={unit} />)
        )}
      </section>

      <section className="detail-section">
        <div className="section-head">
          <span className="label">Instructions</span>
          {assistedOn && pattern.files.length > 0 && !editingSteps && (
            <button type="button" className="button plain" onClick={() => setExtractingSteps(true)}>
              Extract from PDF
            </button>
          )}
          <button type="button" className="button plain" onClick={() => setEditingSteps((open) => !open)}>
            {editingSteps ? 'Done' : 'Edit'}
          </button>
        </div>
        {editingSteps ? (
          <InstructionsEditor pattern={pattern} onChanged={() => void reload()} />
        ) : (
          <InstructionSteps steps={pattern.steps} />
        )}
        {!editingSteps && pattern.steps.length === 0 && <p className="muted">No steps yet.</p>}
      </section>

      {extractingSteps && (
        <AssistedSteps
          patternId={pattern.id}
          files={pattern.files}
          existingStepCount={pattern.steps.length}
          onClose={() => setExtractingSteps(false)}
          onAdded={() => {
            setExtractingSteps(false)
            toast({ message: 'Steps added.' })
            void reload()
          }}
        />
      )}

      <PatternFileField
        patternId={pattern.id}
        patternName={pattern.name}
        files={pattern.files}
        onChanged={() => void reload()}
      />

      {photoError && <p className="error">{photoError}</p>}

      <div className="actions">
        <button type="button" className="button" onClick={back}>
          Back
        </button>
        <button type="button" className="button" onClick={() => setSheet('edit')}>
          Edit
        </button>
        <button type="button" className="button danger" onClick={() => void remove()}>
          Delete
        </button>
      </div>

      {sheet === 'edit' && (
        <EntitySheet
          key="pattern-detail-edit"
          title="Edit pattern"
          fields={PATTERN_FIELDS}
          record={pattern as unknown as Record<string, unknown>}
          onSave={save}
          onDelete={remove}
          onClose={() => {
            setSheet(null)
            setPendingPhoto(null)
            setPendingPrepared(null)
          }}
          leading={
            <>
              <PhotoField
                entityType="pattern"
                entityId={id}
                photos={photos as Photo[]}
                pendingFile={pendingPhoto}
                pendingPrepared={pendingPrepared}
                onPendingFile={setPendingPhoto}
                onPendingPrepared={setPendingPrepared}
                onChanged={() => void reload()}
                onRequestPhoto={requestPhoto}
              />
              {photoError && <p className="error">{photoError}</p>}
            </>
          }
        />
      )}

      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        style={{ display: 'none' }}
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null
          event.target.value = ''
          void onPhotoChosen(file)
        }}
      />
    </>
  )
}

function ViewSummary({ view, unit }: { view: PatternView; unit: 'metric' | 'imperial' }) {
  return (
    <div className="view-summary">
      <p>
        <b>{view.label}</b>
        {view.description && <span className="muted"> — {view.description}</span>}
      </p>
      {view.requirements.length === 0 ? (
        <p className="muted">No yardage recorded.</p>
      ) : (
        <ul>
          {view.requirements.map((requirement) => (
            <li key={requirement.id}>
              {requirement.role}: {formatStored(requirement.lengthMm, 'fabricLength', unit)}
              {requirement.fabricWidthMm !== null &&
                ` at ${formatStored(requirement.fabricWidthMm, 'fabricWidth', unit)} wide`}
              {requirement.note && <span className="muted"> — {requirement.note}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
