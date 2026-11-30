import { useEffect, useRef, useState } from 'react'
import { api, photoUrl, uploadPhoto } from '../api'
import { EntitySheet } from '../components/EntitySheet'
import { PhotoField } from '../components/PhotoField'
import { PhotoFilters, photoFilterStyle } from '../components/PhotoFilters'
import { useToast } from '../components/Toast'
import { PROJECT_FIELDS } from '../fields'
import { displayField } from '../formValues'
import { navigate } from '../router'
import { preparePhoto, type PreparedPhoto } from '../photo'
import { useUnit } from '../unitPreference'
import { AllocationEditor, CostSummary, ShoppingList, type Project } from './ProjectsScreen'

interface ProjectDetailScreenProps {
  id: string
}

/**
 * The read-only project detail. The record's fields are content; the
 * allocation, cost and shopping list are the project's own working parts, so
 * they stay here rather than behind the edit sheet.
 */
export function ProjectDetailScreen({ id }: ProjectDetailScreenProps) {
  const { unit } = useUnit()
  const toast = useToast()
  const [project, setProject] = useState<Project | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sheet, setSheet] = useState<'edit' | null>(null)
  const [pendingPhoto, setPendingPhoto] = useState<File | null>(null)
  const [pendingPrepared, setPendingPrepared] = useState<PreparedPhoto | null>(null)
  const [photoError, setPhotoError] = useState<string | null>(null)
  const photoInputRef = useRef<HTMLInputElement>(null)

  const reload = async (): Promise<void> => {
    try {
      setProject(await api<Project>(`/api/projects/${id}`))
      setError(null)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load this project.')
    }
  }

  useEffect(() => {
    setProject(null)
    setError(null)
    void reload()
    // The project is addressed by id; nothing else re-fetches it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  const requestPhoto = (): void => {
    setPhotoError(null)
    photoInputRef.current?.click()
  }

  const onPhotoChosen = async (file: File | null): Promise<void> => {
    if (!file) return
    setPhotoError(null)
    try {
      const prepared = await preparePhoto(file)
      await uploadPhoto('project', id, prepared.blob, prepared.widthPx, prepared.heightPx)
      await reload()
    } catch (caught) {
      setPhotoError(caught instanceof Error ? caught.message : 'Could not add the photo.')
    }
  }

  const save = async (values: Record<string, unknown>): Promise<void> => {
    await api(`/api/projects/${id}`, { method: 'PUT', body: values })
    const prepared = pendingPrepared ?? (pendingPhoto ? await preparePhoto(pendingPhoto) : null)
    if (prepared) {
      await uploadPhoto('project', id, prepared.blob, prepared.widthPx, prepared.heightPx)
      setPendingPhoto(null)
      setPendingPrepared(null)
    }
    await reload()
  }

  const remove = async (): Promise<void> => {
    await api(`/api/projects/${id}`, { method: 'DELETE' })
    navigate('projects')
    toast({ message: 'Project deleted.' })
  }

  const back = (): void => {
    if (window.history.length > 1) window.history.back()
    else navigate('projects')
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

  if (project === null) return <p className="empty">Loading…</p>

  const photos = project.photos
  const tags = project.tags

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
        <h2>{project.title}</h2>
        {tags.length > 0 && <p className="meta tags">{tags.map((tag) => `#${tag}`).join(' ')}</p>}
      </div>

      <dl className="detail-fields">
        {PROJECT_FIELDS.filter((spec) => spec.kind !== 'tags').map((spec) => {
          const shown = displayField(spec, project as unknown as Record<string, unknown>, unit)
          if (shown === '' || shown === false) return null
          return (
            <div className="detail-field" key={spec.name}>
              <dt>{spec.label}</dt>
              <dd>{typeof shown === 'boolean' ? 'Yes' : shown}</dd>
            </div>
          )
        })}
      </dl>

      <AllocationEditor project={project} onChanged={() => void reload()} />
      <CostSummary project={project} />
      <ShoppingList project={project} />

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
          key="project-detail-edit"
          title="Edit project"
          fields={PROJECT_FIELDS}
          record={project as unknown as Record<string, unknown>}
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
                entityType="project"
                entityId={id}
                photos={photos}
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
