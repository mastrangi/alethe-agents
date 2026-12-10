import { type CustomAppearance, DEFAULT_CUSTOM_APPEARANCE } from '../types'

type Rgba = { r: number; g: number; b: number; a: number }

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i

export function parseColor(value: string): Rgba | null {
  const text = value.trim()
  const hex = HEX.exec(text)?.[1]
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex
    return {
      r: parseInt(full.slice(0, 2), 16),
      g: parseInt(full.slice(2, 4), 16),
      b: parseInt(full.slice(4, 6), 16),
      a: full.length === 8 ? parseInt(full.slice(6, 8), 16) / 255 : 1,
    }
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(text)?.[1]
  if (!rgb) return null
  const parts = rgb
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map(Number)
  if (parts.length < 3 || parts.slice(0, 3).some((part) => !Number.isFinite(part))) return null
  const alpha = parts[3]
  return {
    r: parts[0],
    g: parts[1],
    b: parts[2],
    a: alpha !== undefined && Number.isFinite(alpha) ? alpha : 1,
  }
}

function toCss({ r, g, b, a }: Rgba): string {
  const round = (n: number) => Math.round(Math.min(255, Math.max(0, n)))
  if (a >= 1) {
    return `#${[r, g, b].map((n) => round(n).toString(16).padStart(2, '0')).join('')}`
  }
  return `rgba(${round(r)}, ${round(g)}, ${round(b)}, ${Math.round(a * 1000) / 1000})`
}

/** `amount` of `to` over `from`, both opaque. */
function mix(from: Rgba, to: Rgba, amount: number): Rgba {
  return {
    r: from.r + (to.r - from.r) * amount,
    g: from.g + (to.g - from.g) * amount,
    b: from.b + (to.b - from.b) * amount,
    a: 1,
  }
}

export function luminance({ r, g, b }: Rgba): number {
  const channel = (n: number) => {
    const c = n / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

const WHITE: Rgba = { r: 255, g: 255, b: 255, a: 1 }
const BLACK: Rgba = { r: 0, g: 0, b: 0, a: 1 }

const BACKGROUND_VARS = ['--bg', '--bg-elevated', '--bg-sunken', '--shape-tabs-lane-bg'] as const
const PANEL_VARS = [
  '--panel',
  '--panel-hover',
  '--surface-card-default',
  '--surface-card-default-strong',
] as const
const BORDER_VARS = ['--border', '--border-subtle'] as const
const TEXT_VARS = [
  '--fg',
  '--fg-muted',
  '--fg-faint',
  '--text-primary',
  '--text-secondary',
  '--text-tertiary',
  '--text-quaternary',
] as const
const ACCENT_VARS = [
  '--accent',
  '--accent-strong',
  '--accent-on',
  '--accent-soft',
  '--accent-faint',
  '--accent-border',
  '--accent-ring',
  '--accent-bg-soft',
  '--accent-border-soft',
  '--surface-card-selected',
  '--border-accent',
  '--focus-ring',
] as const
const RADIUS_VARS = ['--radius-sm', '--radius-md', '--radius-lg'] as const

/** Every variable this module may set on the root element. */
export const MANAGED_VARS: readonly string[] = [
  ...BACKGROUND_VARS,
  ...PANEL_VARS,
  ...BORDER_VARS,
  ...TEXT_VARS,
  ...ACCENT_VARS,
  ...RADIUS_VARS,
  '--surface-modal',
  '--font-sans',
]

const clamp = (value: unknown, min: number, max: number, fallback: number) => {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

function normalizeColor(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const parsed = parseColor(value)
  return parsed ? toCss({ ...parsed, a: 1 }) : null
}

function normalizeText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim().slice(0, max)
  return text.length > 0 ? text : null
}

export function normalizeCustomAppearance(raw: unknown): CustomAppearance {
  const d = DEFAULT_CUSTOM_APPEARANCE
  const v = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    wallpaperPath: normalizeText(v.wallpaperPath, 4096),
    wallpaperDim: clamp(v.wallpaperDim, 0, 0.85, d.wallpaperDim),
    wallpaperBlur: clamp(v.wallpaperBlur, 0, 40, d.wallpaperBlur),
    panelOpacity: clamp(v.panelOpacity, 0.3, 1, d.panelOpacity),
    terminalOpacity: clamp(v.terminalOpacity, 0, 1, d.terminalOpacity),
    accent: normalizeColor(v.accent),
    background: normalizeColor(v.background),
    panel: normalizeColor(v.panel),
    text: normalizeColor(v.text),
    radiusScale: clamp(v.radiusScale, 0, 2.5, d.radiusScale),
    uiFont: normalizeText(v.uiFont, 200),
    terminalFontSize: Math.round(clamp(v.terminalFontSize, 10, 24, d.terminalFontSize)),
  }
}

/** Font family value for CSS: the name quoted, then the theme's stack as fallback. */
function fontStack(name: string, fallback: string): string {
  const quoted = /^[\w -]+$/.test(name) ? `'${name}'` : name
  return fallback ? `${quoted}, ${fallback}` : quoted
}

/**
 * Values to set on the root, given the theme's own (`base`, read with the overrides removed).
 * Pure, so it can be tested without a page.
 */
export function computeOverrides(
  base: Record<string, string>,
  custom: CustomAppearance,
): Record<string, string> {
  const out: Record<string, string> = {}
  const read = (name: string) => parseColor(base[name] ?? '')

  const baseBg = (custom.background ? parseColor(custom.background) : null) ?? read('--bg')
  const dark = baseBg ? luminance(baseBg) < 0.4 : true
  const contrast = dark ? WHITE : BLACK

  if (custom.background && baseBg) {
    out['--bg'] = toCss(baseBg)
    out['--bg-elevated'] = toCss(mix(baseBg, contrast, 0.07))
    out['--bg-sunken'] = toCss(mix(baseBg, contrast, 0.04))
    out['--shape-tabs-lane-bg'] = out['--bg-sunken']
    out['--surface-modal'] = out['--bg-elevated']
  }

  const panel = custom.panel ? parseColor(custom.panel) : null
  if (panel) {
    out['--panel'] = toCss(panel)
    out['--panel-hover'] = toCss(mix(panel, contrast, 0.06))
    out['--surface-card-default'] = out['--panel']
    out['--surface-card-default-strong'] = out['--panel-hover']
    out['--border'] = out['--panel']
    out['--border-subtle'] = out['--panel']
  }

  const text = custom.text ? parseColor(custom.text) : null
  if (text) {
    const behind = baseBg ?? (dark ? BLACK : WHITE)
    out['--fg'] = toCss(text)
    out['--text-primary'] = out['--fg']
    out['--fg-muted'] = toCss(mix(text, behind, 0.2))
    out['--text-secondary'] = out['--fg-muted']
    out['--fg-faint'] = toCss(mix(text, behind, 0.42))
    out['--text-tertiary'] = out['--fg-faint']
    out['--text-quaternary'] = toCss(mix(text, behind, 0.58))
  }

  const accent = custom.accent ? parseColor(custom.accent) : null
  if (accent) {
    const soft = toCss({ ...accent, a: 0.14 })
    const border = toCss({ ...accent, a: 0.45 })
    out['--accent'] = toCss(accent)
    out['--accent-strong'] = toCss(mix(accent, contrast, 0.18))
    out['--accent-on'] = luminance(accent) > 0.45 ? '#111111' : '#ffffff'
    out['--accent-soft'] = soft
    out['--accent-faint'] = toCss({ ...accent, a: 0.08 })
    out['--accent-bg-soft'] = soft
    out['--surface-card-selected'] = soft
    out['--accent-border'] = border
    out['--accent-border-soft'] = border
    out['--border-accent'] = border
    out['--accent-ring'] = toCss({ ...accent, a: 0.28 })
    out['--focus-ring'] = out['--accent']
  }

  if (custom.radiusScale !== 1) {
    for (const name of RADIUS_VARS) {
      const px = parseFloat(base[name] ?? '')
      if (Number.isFinite(px)) out[name] = `${Math.round(px * custom.radiusScale * 10) / 10}px`
    }
  }

  if (custom.uiFont) out['--font-sans'] = fontStack(custom.uiFont, base['--font-sans'] ?? '')

  // See-through surfaces only make sense with a picture behind them.
  if (custom.wallpaperPath && custom.panelOpacity < 1) {
    const alpha = custom.panelOpacity
    for (const name of [...BACKGROUND_VARS, ...PANEL_VARS]) {
      const color = parseColor(out[name] ?? base[name] ?? '')
      if (color) out[name] = toCss({ ...color, a: Math.min(color.a, alpha) })
    }
    const modal = parseColor(out['--surface-modal'] ?? base['--surface-modal'] ?? '')
    if (modal) out['--surface-modal'] = toCss({ ...modal, a: Math.max(alpha, 0.94) })
  }

  return out
}

/** Applies `custom` over the theme currently on `root` (call again after a theme change). */
export function applyCustomAppearance(root: HTMLElement, custom: CustomAppearance): void {
  for (const name of MANAGED_VARS) root.style.removeProperty(name)
  const styles = getComputedStyle(root)
  const base: Record<string, string> = {}
  for (const name of MANAGED_VARS) base[name] = styles.getPropertyValue(name).trim()
  for (const [name, value] of Object.entries(computeOverrides(base, custom))) {
    root.style.setProperty(name, value)
  }
  root.dataset.wallpaper = custom.wallpaperPath ? 'on' : 'off'
}

/** The terminal background with the chosen opacity (xterm needs `allowTransparency`). */
export function terminalBackground(color: string | undefined, opacity: number): string | undefined {
  if (!color || opacity >= 1) return color
  const parsed = parseColor(color)
  return parsed ? toCss({ ...parsed, a: parsed.a * opacity }) : color
}
