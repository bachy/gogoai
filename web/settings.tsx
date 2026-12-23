// Panneau des réglages : construit d'après FIELDS (shared/settings.ts).
import { useEffect, useRef, useState } from 'preact/hooks';
import { hasKey, t } from '../shared/i18n.js';
import { FIELDS, type Field, type FieldErrors, type FieldKey, type SettingsState, type SettingValue, type SettingValues } from '../shared/settings.js';

const SECTIONS = ['general', 'katago', 'coaches'] as const;

export interface SaveResult { errors?: FieldErrors; restarting?: boolean }

export function SettingsPanel({ state, busy, result, onSave, onClose }: {
  state: SettingsState; busy: boolean; result: SaveResult | null;
  onSave: (v: Partial<SettingValues>) => void; onClose: () => void;
}) {
  const [values, setValues] = useState<SettingValues>(state.values);
  const [saving, setSaving] = useState(false);
  const box = useRef<HTMLFormElement>(null);
  const set = (k: FieldKey, v: SettingValue) => setValues((x) => ({ ...x, [k]: v }));
  const changed = FIELDS.filter((f) => values[f.key] !== state.values[f.key]);

  useEffect(() => { box.current?.querySelector<HTMLElement>('select, input')?.focus(); }, []);
  // réponse du serveur : erreurs à corriger, ou tout est enregistré
  useEffect(() => { if (result) { setSaving(false); if (!result.errors) onClose(); } }, [result]);

  const submit = (e: Event) => {
    e.preventDefault();
    if (busy || saving) return;
    if (!changed.length) { onClose(); return; }
    setSaving(true);
    onSave(Object.fromEntries(changed.map((f) => [f.key, values[f.key]])));
  };
  const k = state.katago;
  return (
    <div class="overlay" role="dialog" aria-modal="true" aria-label={t('settings')} onMouseDown={(e) => { if (e.target === e.currentTarget && !changed.length) onClose(); }}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose(); }}>
      <form class="settings" ref={box} onSubmit={submit}>
        <h2>{t('settings')}</h2>
        <div class="fields">
          {state.setup && <p class="welcome">{t('set.welcome')}</p>}
          {SECTIONS.map((s) => (
            <fieldset key={s}>
              <legend>{t(`set.section.${s}`)}</legend>
              {s === 'katago' && <p class={'kata-state ' + k.state}>{k.state === 'error' ? t('kata.error', { msg: k.error ?? '' }) : t(`kata.${k.state}`)}</p>}
              {FIELDS.filter((f) => f.section === s).map((f) => (
                <Row key={f.key} f={f} value={values[f.key]} error={result?.errors?.[f.key]} onChange={(v) => set(f.key, v)} />
              ))}
            </fieldset>
          ))}
        </div>
        <footer>
          <span class="muted">{busy ? t('set.busy') : `${t('set.restartNote')} ${t('set.file', { file: state.file })}`}</span>
          <button type="button" onClick={onClose}>{t('set.cancel')}</button>
          <button type="submit" class="primary" disabled={busy || saving}>{saving ? t('set.saving') : t('set.save')}</button>
        </footer>
      </form>
    </div>
  );
}

function Row({ f, value, error, onChange }: { f: Field; value: SettingValue; error?: string; onChange: (v: SettingValue) => void }) {
  const id = `set-${f.key}`, help = `set.${f.key}.help`;
  const common = { id, 'aria-invalid': !!error, 'aria-describedby': `${id}-help` };
  const shown = typeof value === 'boolean' ? '' : value;
  const text = (e: Event) => (e.target as HTMLInputElement).value;
  return (
    <div class={'row' + (error ? ' invalid' : '')}>
      <label for={id}>{t(`set.${f.key}`)}{!f.live && <span class="restart"> ⟳</span>}</label>
      {f.kind === 'toggle' ? (
        <input {...common} type="checkbox" checked={value === true} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
      ) : f.kind === 'choice' ? (
        <select {...common} value={shown} onChange={(e) => onChange(text(e))}>
          {f.choices!.map(([v, name]) => <option value={v}>{hasKey(name) ? t(name) : name}</option>)}
        </select>
      ) : f.kind === 'lines' ? (
        <textarea {...common} rows={3} value={shown} onInput={(e) => onChange(text(e))} />
      ) : f.kind === 'number' ? (
        <input {...common} type="number" min={f.min} max={f.max} step={1} value={shown}
          onInput={(e) => onChange(text(e) === '' ? '' : Number(text(e)))} />
      ) : (
        <input {...common} type="text" spellcheck={false} value={shown} onInput={(e) => onChange(text(e))} />
      )}
      <small id={`${id}-help`}>{error ?? (hasKey(help) ? t(help) : '')}</small>
    </div>
  );
}
