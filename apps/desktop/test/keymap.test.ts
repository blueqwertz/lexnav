import { describe, expect, it } from 'vitest'
import {
  COMMANDS,
  commandForKey,
  evalWhen,
  eventToSpec,
  formatKey,
  keysFor,
  menuAccelerator,
  shortcutHint,
  toAccelerator,
  type Platform
} from '../src/shared/keymap'

const ev = (key: string, mods: Partial<{ ctrl: boolean; alt: boolean; shift: boolean; meta: boolean; code: string }> = {}) => ({
  key,
  code: mods.code,
  ctrlKey: !!mods.ctrl,
  altKey: !!mods.alt,
  shiftKey: !!mods.shift,
  metaKey: !!mods.meta
})

describe('eventToSpec', () => {
  it('printable keys carry Shift in the character', () => {
    expect(eventToSpec(ev('G', { shift: true }), 'mac')).toBe('G')
    expect(eventToSpec(ev('?', { shift: true }), 'other')).toBe('?')
    expect(eventToSpec(ev('+'), 'other')).toBe('+')
    expect(eventToSpec(ev('>', { shift: true }), 'other')).toBe('>')
  })
  it('named keys and modifiers', () => {
    expect(eventToSpec(ev(' '), 'mac')).toBe('space')
    expect(eventToSpec(ev(' ', { shift: true }), 'mac')).toBe('shift+space')
    expect(eventToSpec(ev('Escape'), 'mac')).toBe('esc')
    expect(eventToSpec(ev('PageDown'), 'other')).toBe('pgdown')
    expect(eventToSpec(ev('F2'), 'other')).toBe('f2')
    expect(eventToSpec(ev('Tab', { shift: true }), 'other')).toBe('shift+tab')
    expect(eventToSpec(ev('k', { ctrl: true }), 'other')).toBe('ctrl+k')
    expect(eventToSpec(ev('k', { meta: true }), 'mac')).toBe('cmd+k')
    expect(eventToSpec(ev('P', { meta: true, shift: true, code: 'KeyP' }), 'mac')).toBe('shift+cmd+p'.replace('shift+cmd', 'shift+cmd'))
  })
  it('Alt+digit on the Mac uses the physical key (Alt+1 types ¡)', () => {
    expect(eventToSpec(ev('¡', { alt: true, code: 'Digit1' }), 'mac')).toBe('alt+1')
    expect(eventToSpec(ev('1', { meta: true, code: 'Digit1' }), 'mac')).toBe('cmd+1')
  })
  it('AltGr characters on Windows/Linux are characters, not ctrl+alt', () => {
    expect(eventToSpec(ev('@', { ctrl: true, alt: true, code: 'KeyQ' }), 'other')).toBe('@')
  })
  it('bare modifiers produce nothing', () => {
    expect(eventToSpec(ev('Shift', { shift: true }), 'mac')).toBe('')
  })
})

describe('commands from keys (TUI keys + ⌘)', () => {
  const ctx = { version: false, compare: false, selection: false, split: false, find: false }
  const k = (spec: string, c = ctx, p: Platform = 'other', input = false) => commandForKey(spec, p, c, input)?.id
  it('TUI keys', () => {
    expect(k('n')).toBe('nextPart')
    expect(k('t')).toBe('splitToggle')
    expect(k('W')).toBe('watchToggle')
    expect(k('J')).toBe('judikatur')
    expect(k('D')).toBe('lawAt')
    expect(k('alt+3')).toBe('griff3')
    expect(k('cmd+3', ctx, 'mac')).toBe('griff3')
    expect(k('ctrl+w')).toBe('watchlist')
    expect(k('cmd+w', ctx, 'mac')).toBe('closeTab')
    expect(k('f2')).toBe('palette')
    expect(k('?')).toBe('help')
  })
  it.each([['f', 'find'], ['k', 'quickSearch']])('uses the platform modifier for %s', (key, id) => {
    for (const inInput of [false, true]) {
      expect(k(`cmd+${key}`, ctx, 'mac', inInput)).toBe(id)
      expect(k(`ctrl+${key}`, ctx, 'mac', inInput)).toBeUndefined()
      expect(k(`ctrl+${key}`, ctx, 'other', inInput)).toBe(id)
      expect(k('/', ctx, 'mac', inInput)).toBeUndefined()
      expect(k('/', ctx, 'other', inInput)).toBeUndefined()
    }
  })
  it('c: copy, in a Fassung the comparison (with a selection: copy)', () => {
    expect(k('c')).toBe('copy')
    expect(k('c', { ...ctx, version: true })).toBe('compareCurrent')
    expect(k('c', { ...ctx, version: true, selection: true })).toBe('copy')
  })
  it('s: only in a Fassung/Vergleich (side-by-side ↔ Markup), no summary (shrinkwrap removed)', () => {
    expect(k('s')).toBeUndefined()
    expect(k('s', { ...ctx, version: true })).toBe('compareLayout')
  })
  it('in a text field only global combos count', () => {
    expect(k('n', ctx, 'other', true)).toBeUndefined()
    expect(k('/', ctx, 'other', true)).toBeUndefined()
    expect(k('ctrl+k', ctx, 'other', true)).toBe('quickSearch')
    expect(k('cmd+f', ctx, 'mac', true)).toBe('find')
  })
  it('no key is bound twice unless the conditions exclude each other', () => {
    const names = ['version', 'compare', 'selection', 'split', 'find']
    const combos: Record<string, boolean>[] = []
    for (let m = 0; m < 1 << names.length; m++) combos.push(Object.fromEntries(names.map((n, i) => [n, !!(m & (1 << i))])))
    for (const p of ['mac', 'other'] as Platform[]) {
      const by = new Map<string, string[]>()
      for (const c of COMMANDS) for (const s of keysFor(c, p)) by.set(s, [...(by.get(s) ?? []), c.id])
      for (const [spec, ids] of by) {
        if (ids.length < 2) continue
        for (const c of combos) {
          const live = ids.filter((id) => evalWhen(COMMANDS.find((x) => x.id === id)!.when, c))
          expect(live.length, `${p}: ${spec} → ${live.join(', ')} in ${JSON.stringify(c)}`).toBeLessThanOrEqual(1)
        }
      }
    }
  })
  it('every command has a title and a help group', () => {
    for (const c of COMMANDS) {
      expect(c.title.length).toBeGreaterThan(2)
      expect(c.group).toBeTruthy()
    }
  })
})

describe('display and menu accelerators', () => {
  it('formats per platform', () => {
    expect(formatKey('cmd+shift+p', 'mac')).toBe('⇧⌘P')
    expect(formatKey('ctrl+shift+p', 'other')).toBe('Strg+Umschalt+P')
    expect(formatKey('alt+1', 'other')).toBe('Alt+1')
    expect(formatKey('space', 'other')).toBe('Leertaste')
    expect(formatKey('+', 'other')).toBe('+')
    expect(formatKey('f2', 'mac')).toBe('F2')
    expect(shortcutHint('quickSearch', 'mac')).toBe('⌘K')
  })
  it('Electron accelerators', () => {
    expect(toAccelerator('cmd+shift+p')).toBe('Command+Shift+P')
    expect(toAccelerator('ctrl+k')).toBe('Ctrl+K')
    expect(toAccelerator('G')).toBe('Shift+G')
    expect(toAccelerator('+')).toBe('Plus')
    expect(toAccelerator('f2')).toBe('F2')
    expect(toAccelerator('<')).toBe('')
  })
  it('Mac menus register only ⌘ combos; elsewhere plain keys are shown, not registered', () => {
    expect(menuAccelerator('quickSearch', 'mac')).toEqual({ accelerator: 'Command+K', register: true })
    expect(menuAccelerator('references', 'mac')).toBeNull()
    expect(menuAccelerator('references', 'other')).toEqual({ accelerator: 'R', register: false })
    expect(menuAccelerator('quickSearch', 'other')).toEqual({ accelerator: 'Ctrl+K', register: true })
    expect(menuAccelerator('closeTab', 'mac')).toEqual({ accelerator: 'Command+W', register: true })
    expect(menuAccelerator('palette', 'other')).toEqual({ accelerator: 'F2', register: true })
  })
})

describe('shortcut hints', () => {
  it('global commands show the combo, reader commands the TUI key', () => {
    expect(shortcutHint('quickSearch', 'other')).toBe('Strg+K')
    expect(shortcutHint('references', 'mac')).toBe('r')
    expect(shortcutHint('citation', 'mac')).toBe('y')
    expect(shortcutHint('settings', 'mac')).toBe('⌘,')
    expect(shortcutHint('griff2', 'mac')).toBe('⌘2')
    expect(shortcutHint('griff2', 'other')).toBe('Alt+2')
  })
})
