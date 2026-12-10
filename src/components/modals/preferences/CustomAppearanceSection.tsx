import { Check, ImagePlus, Minus, Monitor, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import { pickFile } from '../../../lib/dialog'
import type { MessageKey } from '../../../lib/i18n'
import { useT } from '../../../lib/i18n'
import {
  appearanceClearWallpaper,
  appearanceImportWallpaper,
  appearanceMacWallpaper,
} from '../../../lib/tauri'
import { type CustomAppearance, DEFAULT_CUSTOM_APPEARANCE } from '../../../lib/types'
import { useProjectsStore } from '../../../stores/projectsStore'
import styles from './CustomAppearanceSection.module.css'
import { SettingsSection } from './primitives'

/** Picked to read well over dark and light themes alike. */
const ACCENT_PALETTE = [
  '#e95420',
  '#f97316',
  '#eab308',
  '#84cc16',
  '#10b981',
  '#14b8a6',
  '#0ea5e9',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#ef4444',
  '#94a3b8',
]

const UI_FONTS = [
  'Inter',
  '-apple-system',
  'Helvetica Neue',
  'Avenir Next',
  'Gill Sans',
  'Futura',
  'Georgia',
  'Menlo',
  'Caskaydia Cove Nerd Font Mono',
]

const IMAGE_FILTERS = [
  { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'heic', 'webp', 'gif', 'tiff', 'bmp'] },
]

function errorKey(error: unknown): MessageKey {
  const text = String(error)
  if (text.includes('appearance_mac_wallpaper_unavailable')) return 'prefs.custom.macUnavailable'
  if (text.includes('appearance_unsupported_image')) return 'prefs.custom.unsupported'
  return 'prefs.custom.importFailed'
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
  resetTo,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  format: (value: number) => string
  onChange: (value: number) => void
  resetTo: number
}) {
  return (
    <div className={styles.row}>
      <span className={styles.label}>{label}</span>
      <div className={styles.slider}>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
          aria-label={label}
        />
        <strong>{format(value)}</strong>
        <button
          type="button"
          onClick={() => onChange(resetTo)}
          disabled={value === resetTo}
          aria-label={label}
        >
          <RotateCcw size={14} />
        </button>
      </div>
    </div>
  )
}

function ColorRow({
  label,
  value,
  fallback,
  onChange,
  resetLabel,
}: {
  label: string
  value: string | null
  fallback: string
  onChange: (value: string | null) => void
  resetLabel: string
}) {
  return (
    <div className={styles.row}>
      <span className={styles.label}>{label}</span>
      <div className={styles.colorControl}>
        <input
          type="color"
          value={value ?? fallback}
          onChange={(event) => onChange(event.target.value)}
          aria-label={label}
        />
        <code>{value ?? resetLabel}</code>
        <button type="button" onClick={() => onChange(null)} disabled={value === null}>
          <RotateCcw size={14} />
          <span>{resetLabel}</span>
        </button>
      </div>
    </div>
  )
}

/** Hex value of a theme variable, for the color pickers' starting point. */
function themeColor(name: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return /^#[0-9a-f]{6}$/i.test(value) ? value : '#808080'
}

export function CustomAppearanceSection() {
  const t = useT()
  const custom = useProjectsStore(
    (s) => s.preferences.customAppearance ?? DEFAULT_CUSTOM_APPEARANCE,
  )
  const setPreferences = useProjectsStore((s) => s.setPreferences)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<MessageKey | null>(null)
  const [fontDraft, setFontDraft] = useState(custom.uiFont ?? '')

  useEffect(() => setFontDraft(custom.uiFont ?? ''), [custom.uiFont])

  const update = (patch: Partial<CustomAppearance>) => {
    const current =
      useProjectsStore.getState().preferences.customAppearance ?? DEFAULT_CUSTOM_APPEARANCE
    const next = { ...current, ...patch }
    setPreferences({ customAppearance: next })
    if (patch.terminalFontSize !== undefined) {
      window.dispatchEvent(new CustomEvent('alethe:terminal-font-changed'))
    }
  }

  const importFrom = async (getSource: () => Promise<string | null>) => {
    setError(null)
    setBusy(true)
    try {
      const source = await getSource()
      if (!source) return
      update({ wallpaperPath: await appearanceImportWallpaper(source) })
    } catch (err) {
      setError(errorKey(err))
    } finally {
      setBusy(false)
    }
  }

  const removeWallpaper = async () => {
    setError(null)
    update({ wallpaperPath: null })
    await appearanceClearWallpaper().catch(() => {})
  }

  const resetAll = async () => {
    setPreferences({ customAppearance: DEFAULT_CUSTOM_APPEARANCE })
    window.dispatchEvent(new CustomEvent('alethe:terminal-font-changed'))
    await appearanceClearWallpaper().catch(() => {})
  }

  const percent = (value: number) => `${Math.round(value * 100)}%`
  const fromTheme = t('prefs.custom.fromTheme')

  return (
    <SettingsSection
      id="custom-appearance"
      title={t('prefs.custom.title')}
      description={t('prefs.custom.desc')}
    >
      <div className={styles.group}>
        <h3>{t('prefs.custom.wallpaper')}</h3>
        <div className={styles.buttons}>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void importFrom(() =>
                pickFile({ title: t('prefs.custom.pickImage'), filters: IMAGE_FILTERS }),
              )
            }
          >
            <ImagePlus size={15} />
            {t('prefs.custom.pickImage')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void importFrom(appearanceMacWallpaper)}
          >
            <Monitor size={15} />
            {t('prefs.custom.useMacWallpaper')}
          </button>
          {custom.wallpaperPath ? (
            <button type="button" disabled={busy} onClick={() => void removeWallpaper()}>
              <Trash2 size={15} />
              {t('prefs.custom.removeWallpaper')}
            </button>
          ) : null}
        </div>
        {error ? <p className={styles.error}>{t(error)}</p> : null}
        {custom.wallpaperPath ? (
          <>
            <Slider
              label={t('prefs.custom.dim')}
              value={custom.wallpaperDim}
              min={0}
              max={0.85}
              step={0.05}
              format={percent}
              onChange={(wallpaperDim) => update({ wallpaperDim })}
              resetTo={DEFAULT_CUSTOM_APPEARANCE.wallpaperDim}
            />
            <Slider
              label={t('prefs.custom.blur')}
              value={custom.wallpaperBlur}
              min={0}
              max={40}
              step={2}
              format={(value) => `${value}px`}
              onChange={(wallpaperBlur) => update({ wallpaperBlur })}
              resetTo={DEFAULT_CUSTOM_APPEARANCE.wallpaperBlur}
            />
            <Slider
              label={t('prefs.custom.panelOpacity')}
              value={custom.panelOpacity}
              min={0.3}
              max={1}
              step={0.05}
              format={percent}
              onChange={(panelOpacity) => update({ panelOpacity })}
              resetTo={DEFAULT_CUSTOM_APPEARANCE.panelOpacity}
            />
          </>
        ) : (
          <p className={styles.hint}>{t('prefs.custom.wallpaperHint')}</p>
        )}
        <Slider
          label={t('prefs.custom.terminalOpacity')}
          value={custom.terminalOpacity}
          min={0}
          max={1}
          step={0.05}
          format={percent}
          onChange={(terminalOpacity) => update({ terminalOpacity })}
          resetTo={DEFAULT_CUSTOM_APPEARANCE.terminalOpacity}
        />
      </div>

      <div className={styles.group}>
        <h3>{t('prefs.custom.colors')}</h3>
        <div className={styles.row}>
          <span className={styles.label}>{t('prefs.custom.accent')}</span>
          <div className={styles.palette}>
            {ACCENT_PALETTE.map((color) => (
              <button
                key={color}
                type="button"
                className={styles.swatch}
                style={{ background: color }}
                onClick={() => update({ accent: color })}
                aria-label={color}
                aria-pressed={custom.accent === color}
              >
                {custom.accent === color ? <Check size={13} /> : null}
              </button>
            ))}
            <input
              type="color"
              className={styles.freeColor}
              value={custom.accent ?? themeColor('--accent')}
              onChange={(event) => update({ accent: event.target.value })}
              aria-label={t('prefs.custom.freeColor')}
              title={t('prefs.custom.freeColor')}
            />
            <button
              type="button"
              className={styles.textButton}
              onClick={() => update({ accent: null })}
              disabled={custom.accent === null}
            >
              {fromTheme}
            </button>
          </div>
        </div>
        <ColorRow
          label={t('prefs.custom.background')}
          value={custom.background}
          fallback={themeColor('--bg')}
          onChange={(background) => update({ background })}
          resetLabel={fromTheme}
        />
        <ColorRow
          label={t('prefs.custom.panels')}
          value={custom.panel}
          fallback={themeColor('--panel')}
          onChange={(panel) => update({ panel })}
          resetLabel={fromTheme}
        />
        <ColorRow
          label={t('prefs.custom.text')}
          value={custom.text}
          fallback={themeColor('--fg')}
          onChange={(text) => update({ text })}
          resetLabel={fromTheme}
        />
      </div>

      <div className={styles.group}>
        <h3>{t('prefs.custom.shapeAndText')}</h3>
        <Slider
          label={t('prefs.custom.corners')}
          value={custom.radiusScale}
          min={0}
          max={2.5}
          step={0.25}
          format={percent}
          onChange={(radiusScale) => update({ radiusScale })}
          resetTo={DEFAULT_CUSTOM_APPEARANCE.radiusScale}
        />
        <div className={styles.row}>
          <span className={styles.label}>{t('prefs.custom.uiFont')}</span>
          <div className={styles.fontControl}>
            <input
              type="text"
              list="alethe-ui-fonts"
              value={fontDraft}
              placeholder={fromTheme}
              onChange={(event) => setFontDraft(event.target.value)}
              onBlur={() => update({ uiFont: fontDraft.trim() || null })}
              onKeyDown={(event) => {
                if (event.key === 'Enter') update({ uiFont: fontDraft.trim() || null })
              }}
              aria-label={t('prefs.custom.uiFont')}
            />
            <datalist id="alethe-ui-fonts">
              {UI_FONTS.map((font) => (
                <option key={font} value={font} />
              ))}
            </datalist>
            <button
              type="button"
              onClick={() => update({ uiFont: null })}
              disabled={custom.uiFont === null}
              aria-label={fromTheme}
            >
              <RotateCcw size={14} />
            </button>
          </div>
        </div>
        <div className={styles.row}>
          <span className={styles.label}>{t('prefs.custom.terminalFontSize')}</span>
          <div className={styles.stepper}>
            <button
              type="button"
              onClick={() => update({ terminalFontSize: custom.terminalFontSize - 1 })}
              disabled={custom.terminalFontSize <= 10}
              aria-label={t('prefs.zoomDecrease')}
            >
              <Minus size={14} />
            </button>
            <strong>{custom.terminalFontSize}px</strong>
            <button
              type="button"
              onClick={() => update({ terminalFontSize: custom.terminalFontSize + 1 })}
              disabled={custom.terminalFontSize >= 24}
              aria-label={t('prefs.zoomIncrease')}
            >
              <Plus size={14} />
            </button>
          </div>
        </div>
      </div>

      <button type="button" className={styles.resetAll} onClick={() => void resetAll()}>
        <RotateCcw size={14} />
        {t('prefs.custom.resetAll')}
      </button>
    </SettingsSection>
  )
}
