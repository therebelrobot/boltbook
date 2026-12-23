import { useState } from 'react'
import { api } from '../api'
import { cutRateMinorPerMetre, priceSummary } from '../pricing'
import { formatMoney, formatRate } from '../format'
import { useToast } from './Toast'
import { formatStored, fromStored, toStoredKeeping, unitLabel } from '../units'
import { shrinkSummary } from '../wash'
import { useUnit } from '../unitPreference'
import type { FabricCut } from '../../shared/model'

/**
 * The cuts of one fabric, edited where they live: the piece's remaining length,
 * what it was bought as, its price and the day it arrived. The fabric's own
 * totals are the sum of these — there is no second number to keep in step.
 *
 * A cut cannot move to another fabric and the last one cannot be deleted (the
 * server refuses both); the piece is what the person physically cut.
 */
export function CutsEditor({ fabricId, cuts, onChanged }: { fabricId: string; cuts: readonly FabricCut[]; onChanged: () => void }) {
  const toast = useToast()
  const { unit } = useUnit()
  // What the cloth cost and what that works out at, per currency — derived from
  // the pieces, never stored (v2-plan §16).
  const summary = priceSummary(cuts)

  return (
    <div className="cuts-editor">
      <span className="label" style={{ display: 'block', fontSize: '0.8125rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
        Cuts
      </span>
      <p className="muted small" style={{ marginTop: 0 }}>
        {cuts.length === 1 ? 'One piece.' : `${cuts.length} pieces.`} What is left is their sum.
      </p>

      {cuts.map((cut) => (
        <CutRow key={cut.id} fabricId={fabricId} cut={cut} canRemove={cuts.length > 1} onChanged={onChanged} toast={toast} />
      ))}

      {summary.length > 0 && (
        <div className="cut-summary">
          <span className="label">Worth</span>
          {summary.map((entry) => (
            <p key={entry.currency}>
              <b>{formatMoney(entry.costMinor, entry.currency)}</b>
              {entry.rateMinorPerMetre !== null && (
                <span className="muted"> · {formatRate(entry.rateMinorPerMetre, entry.currency, unit)}</span>
              )}
              {entry.rateMinorPerMetre !== null && entry.cutsCounted < entry.cutsPriced && (
                <span className="muted">
                  {' '}
                  over {entry.cutsCounted} of {entry.cutsPriced} pieces
                </span>
              )}
            </p>
          ))}
        </div>
      )}

      <button
        type="button"
        className="button"
        onClick={() =>
          void (async () => {
            try {
              await api(`/api/fabrics/${fabricId}/cuts`, {
                method: 'POST',
                body: { lengthMm: null, originalLengthMm: null, costMinor: null, currency: null, acquiredOn: null },
              })
              onChanged()
            } catch (caught) {
              toast({ message: caught instanceof Error ? caught.message : 'Could not add the cut.' })
            }
          })()
        }
      >
        Add a cut
      </button>
    </div>
  )
}

interface CutRowProps {
  fabricId: string
  cut: FabricCut
  canRemove: boolean
  onChanged: () => void
  toast: ReturnType<typeof useToast>
}

function CutRow({ fabricId, cut, canRemove, onChanged, toast }: CutRowProps) {
  const { unit } = useUnit()
  const shownLength = (value: number | null): string =>
    value === null ? '' : String(fromStored(value, 'fabricLength', unit))
  const [values, setValues] = useState(() => ({
    remaining: shownLength(cut.lengthMm),
    bought: shownLength(cut.originalLengthMm),
    // Pre-wash is prefilled from what was bought — the two agree at purchase —
    // and stays editable, because the cloth as it measures is the measurement.
    preWash: shownLength(cut.lengthPreWashMm ?? cut.originalLengthMm),
    postWash: shownLength(cut.lengthPostWashMm),
    washedOn: cut.washedOn ?? '',
    price: cut.costMinor === null ? '' : (cut.costMinor / 100).toString(),
    currency: cut.currency ?? '',
    acquiredOn: cut.acquiredOn ?? '',
  }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const toNumberOrNull = (raw: string): number | null => {
    const trimmed = raw.trim()
    if (trimmed === '') return null
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? parsed : null
  }

  const save = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const price = toNumberOrNull(values.price)
      await api(`/api/fabrics/${fabricId}/cuts/${cut.id}`, {
        method: 'PUT',
        body: {
          lengthMm: toStoredKeeping(cut.lengthMm, toNumberOrNull(values.remaining), 'fabricLength', unit),
          originalLengthMm: toStoredKeeping(cut.originalLengthMm, toNumberOrNull(values.bought), 'fabricLength', unit),
          costMinor: price === null ? null : Math.round(price * 100),
          currency: values.currency.trim() === '' ? null : values.currency.trim().toUpperCase(),
          lengthPreWashMm: toStoredKeeping(
            cut.lengthPreWashMm ?? cut.originalLengthMm,
            toNumberOrNull(values.preWash),
            'fabricLength',
            unit,
          ),
          lengthPostWashMm: toStoredKeeping(
            cut.lengthPostWashMm,
            toNumberOrNull(values.postWash),
            'fabricLength',
            unit,
          ),
          washedOn: values.washedOn.trim() === '' ? null : values.washedOn.trim(),
          acquiredOn: values.acquiredOn.trim() === '' ? null : values.acquiredOn.trim(),
        },
      })
      onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the cut.')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await api(`/api/fabrics/${fabricId}/cuts/${cut.id}`, { method: 'DELETE' })
      onChanged()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not remove the cut.')
    } finally {
      setBusy(false)
    }
  }

  const remainingLabel = formatStored(cut.lengthMm, 'fabricLength', unit)
  // The piece's own rate when it has a length to divide by; otherwise the total,
  // because a price with no length has no rate to show (v2-plan §16).
  const shrink = shrinkSummary(cut.lengthPreWashMm, cut.lengthPostWashMm, unit)
  const rate = cutRateMinorPerMetre(cut)
  const priceLabel =
    cut.costMinor === null || !cut.currency
      ? ''
      : rate !== null
        ? ` · ${formatRate(rate, cut.currency, unit)}`
        : ` · ${formatMoney(cut.costMinor, cut.currency)} in all`

  return (
    <div className="cut-row">
      <div className="cut-head">
        <b>
          {cut.lengthMm === null ? `Cut ${cut.position + 1} — unmeasured` : `Cut ${cut.position + 1} — ${remainingLabel} left`}
          {priceLabel}
        </b>
        {canRemove && (
          <button type="button" className="button plain" disabled={busy} onClick={() => void remove()}>
            Remove
          </button>
        )}
      </div>

      {cut.washedOn === null ? (
        // No wash record is not the same claim as "never washed": the cloth may
        // have shrunk already, and its remaining length is a pre-wash figure.
        <p className="warn-line" style={{ margin: '0 0 0.35rem' }}>
          No wash recorded — what is left may still shrink
        </p>
      ) : (
        <p className="muted small" style={{ margin: '0 0 0.35rem' }}>
          {shrink ?? `Washed ${cut.washedOn}`}
        </p>
      )}
      <div className="cut-fields">
        <label className="field">
          <span className="label">
            Remaining ({unitLabel('fabricLength', unit)}
            {cut.washedOn === null ? ', pre-wash' : ''})
          </span>
          <input inputMode="decimal" value={values.remaining} onChange={(event) => setValues((c) => ({ ...c, remaining: event.target.value }))} />
        </label>
        <label className="field">
          <span className="label">Bought ({unitLabel('fabricLength', unit)})</span>
          <input inputMode="decimal" value={values.bought} onChange={(event) => setValues((c) => ({ ...c, bought: event.target.value }))} />
        </label>
        <label className="field">
          <span className="label">Before first wash ({unitLabel('fabricLength', unit)})</span>
          <input inputMode="decimal" value={values.preWash} onChange={(event) => setValues((c) => ({ ...c, preWash: event.target.value }))} />
        </label>
        <label className="field">
          <span className="label">After first wash ({unitLabel('fabricLength', unit)})</span>
          <input inputMode="decimal" value={values.postWash} onChange={(event) => setValues((c) => ({ ...c, postWash: event.target.value }))} />
        </label>
        <label className="field">
          <span className="label">Washed on</span>
          <input placeholder="YYYY-MM-DD" value={values.washedOn} onChange={(event) => setValues((c) => ({ ...c, washedOn: event.target.value }))} />
        </label>
        <label className="field">
          <span className="label">Price</span>
          <input inputMode="decimal" value={values.price} onChange={(event) => setValues((c) => ({ ...c, price: event.target.value }))} />
        </label>
        <label className="field">
          <span className="label">Currency</span>
          <input autoCapitalize="characters" maxLength={3} value={values.currency} onChange={(event) => setValues((c) => ({ ...c, currency: event.target.value }))} />
        </label>
        <label className="field">
          <span className="label">Acquired</span>
          <input placeholder="YYYY-MM-DD" value={values.acquiredOn} onChange={(event) => setValues((c) => ({ ...c, acquiredOn: event.target.value }))} />
        </label>
      </div>
      {error && <p className="error">{error}</p>}
      <button type="button" className="button" disabled={busy} onClick={() => void save()}>
        Save cut
      </button>
    </div>
  )
}
