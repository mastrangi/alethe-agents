import { describe, expect, it } from 'vitest'

import { DEFAULT_CUSTOM_APPEARANCE } from '../types'
import {
  computeOverrides,
  normalizeCustomAppearance,
  parseColor,
  terminalBackground,
} from './custom'

const DARK_BASE: Record<string, string> = {
  '--bg': '#101114',
  '--bg-elevated': '#1f2125',
  '--bg-sunken': '#1a1c1f',
  '--panel': '#2a2d33',
  '--surface-modal': '#1f2125',
  '--radius-sm': '4px',
  '--radius-md': '8px',
  '--radius-lg': '14px',
  '--font-sans': 'Inter, sans-serif',
}

describe('custom appearance', () => {
  it('reads hex and rgb colors', () => {
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 })
    expect(parseColor('rgba(16, 185, 129, 0.16)')).toEqual({ r: 16, g: 185, b: 129, a: 0.16 })
    expect(parseColor('var(--x)')).toBeNull()
  })

  it('changes nothing with the defaults', () => {
    expect(computeOverrides(DARK_BASE, DEFAULT_CUSTOM_APPEARANCE)).toEqual({})
  })

  it('keeps saved values in range and drops bad ones', () => {
    const custom = normalizeCustomAppearance({
      wallpaperDim: 5,
      panelOpacity: 0,
      accent: 'not a color',
      background: '#ABCDEF',
      terminalFontSize: 99,
      uiFont: '   ',
    })
    expect(custom.wallpaperDim).toBe(0.85)
    expect(custom.panelOpacity).toBe(0.3)
    expect(custom.accent).toBeNull()
    expect(custom.background).toBe('#abcdef')
    expect(custom.terminalFontSize).toBe(24)
    expect(custom.uiFont).toBeNull()
    expect(normalizeCustomAppearance(undefined)).toEqual(DEFAULT_CUSTOM_APPEARANCE)
  })

  it('makes surfaces see-through only with a picture', () => {
    const noPicture = computeOverrides(DARK_BASE, {
      ...DEFAULT_CUSTOM_APPEARANCE,
      panelOpacity: 0.5,
    })
    expect(noPicture['--bg']).toBeUndefined()
    const withPicture = computeOverrides(DARK_BASE, {
      ...DEFAULT_CUSTOM_APPEARANCE,
      wallpaperPath: '/p/wallpaper-1.jpg',
      panelOpacity: 0.5,
    })
    expect(withPicture['--bg']).toBe('rgba(16, 17, 20, 0.5)')
    expect(withPicture['--panel']).toBe('rgba(42, 45, 51, 0.5)')
    // Dialogs stay readable.
    expect(withPicture['--surface-modal']).toBe('rgba(31, 33, 37, 0.94)')
  })

  it('derives accent shades, readable text on it, corners and font', () => {
    const out = computeOverrides(DARK_BASE, {
      ...DEFAULT_CUSTOM_APPEARANCE,
      accent: '#e95420',
      radiusScale: 0,
      uiFont: 'Avenir Next',
    })
    expect(out['--accent']).toBe('#e95420')
    expect(out['--accent-on']).toBe('#ffffff')
    expect(out['--accent-soft']).toBe('rgba(233, 84, 32, 0.14)')
    expect(out['--radius-lg']).toBe('0px')
    expect(out['--font-sans']).toBe("'Avenir Next', Inter, sans-serif")
  })

  it('fades the terminal background', () => {
    expect(terminalBackground('#101114', 1)).toBe('#101114')
    expect(terminalBackground('#101114', 0.5)).toBe('rgba(16, 17, 20, 0.5)')
  })
})
