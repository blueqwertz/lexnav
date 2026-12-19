// Native menu bar (Datei / Bearbeiten / Ansicht / Gehe zu / Fenster / Hilfe). Labels and
// accelerators come from the shared keymap; a click sends the command id to the renderer.

import { app, Menu, type MenuItemConstructorOptions } from 'electron'
import { COMMAND_BY_ID, menuAccelerator, type Platform } from '@shared/keymap'

export type Send = (id: string) => void

export function buildMenu(platform: Platform, send: Send, ctx: Record<string, boolean> = {}): Menu {
  const mac = platform === 'mac'
  const cmd = (id: string, extra: Partial<MenuItemConstructorOptions> = {}): MenuItemConstructorOptions => {
    const c = COMMAND_BY_ID[id]
    const acc = menuAccelerator(id, platform)
    const item: MenuItemConstructorOptions = {
      label: c?.title ?? id,
      click: () => send(id),
      ...extra
    }
    if (acc) {
      item.accelerator = acc.accelerator
      if (!acc.register) item.registerAccelerator = false
    }
    return item
  }
  const check = (id: string, key: string): MenuItemConstructorOptions => cmd(id, { type: 'checkbox', checked: !!ctx[key] })
  const sep: MenuItemConstructorOptions = { type: 'separator' }

  const template: MenuItemConstructorOptions[] = []
  if (mac) {
    template.push({
      label: app.name,
      submenu: [
        cmd('about'),
        cmd('updateCheck'),
        sep,
        cmd('settings'),
        sep,
        { role: 'services', label: 'Dienste' },
        sep,
        { role: 'hide', label: `${app.name} ausblenden` },
        { role: 'hideOthers', label: 'Andere ausblenden' },
        { role: 'unhide', label: 'Alle einblenden' },
        sep,
        { role: 'quit', label: `${app.name} beenden` }
      ]
    })
  }
  template.push({
    label: 'Datei',
    submenu: [
      cmd('quickSearch'),
      cmd('projects'),
      sep,
      cmd('newTab'),
      cmd('closeTab'),
      cmd('nextTab'),
      cmd('prevTab'),
      sep,
      cmd('addToProject'),
      cmd('removeGriff'),
      sep,
      cmd('openBrowser'),
      cmd('citation'),
      sep,
      cmd('dataExport'),
      cmd('dataImport'),
      ...(mac ? [] : [sep, cmd('settings'), sep, cmd('quit')])
    ]
  })
  template.push({
    label: 'Bearbeiten',
    submenu: [
      { role: 'undo', label: 'Widerrufen' },
      { role: 'redo', label: 'Wiederholen' },
      sep,
      { role: 'cut', label: 'Ausschneiden' },
      { role: 'copy', label: 'Kopieren' },
      { role: 'paste', label: 'Einsetzen' },
      { role: 'selectAll', label: 'Alles auswählen' },
      sep,
      cmd('find'),
      cmd('findNext'),
      cmd('findPrev'),
      cmd('jump'),
      sep,
      cmd('select'),
      {
        label: 'Markieren',
        submenu: [cmd('mark1'), cmd('mark2'), cmd('mark3'), cmd('mark4'), sep, cmd('unmark')]
      },
      cmd('highlights')
    ]
  })
  template.push({
    label: 'Ansicht',
    submenu: [
      check('sidebarToggle', 'sidebar'),
      check('tocToggle', 'toc'),
      check('rightPanelToggle', 'right'),
      check('splitToggle', 'split'),
      sep,
      cmd('compareLayout'),
      sep,
      {
        label: 'Darstellung',
        submenu: [
          cmd('themeLight', { type: 'radio', checked: ctx.themeLight }),
          cmd('themeDark', { type: 'radio', checked: ctx.themeDark }),
          cmd('themeAuto', { type: 'radio', checked: ctx.themeAuto }),
          sep,
          cmd('themeToggle')
        ]
      },
      cmd('fontToggle'),
      sep,
      { role: 'resetZoom', label: 'Originalgröße' },
      { role: 'zoomIn', label: 'Vergrößern' },
      { role: 'zoomOut', label: 'Verkleinern' },
      sep,
      { role: 'togglefullscreen', label: 'Vollbild' },
      sep,
      { role: 'reload', label: 'Neu laden' },
      { role: 'toggleDevTools', label: 'Entwicklerwerkzeuge' }
    ]
  })
  template.push({
    label: 'Gehe zu',
    submenu: [
      cmd('nextPart'),
      cmd('prevPart'),
      cmd('top'),
      cmd('bottom'),
      sep,
      cmd('references'),
      cmd('fassungen'),
      cmd('compareCurrent'),
      cmd('diffPrevious'),
      cmd('versionPrev'),
      cmd('versionNext'),
      cmd('backToLaw'),
      cmd('lawAt'),
      cmd('judikatur'),
      sep,
      cmd('watchToggle'),
      cmd('watchLaw'),
      cmd('watchlist'),
      cmd('watchCheck'),
      sep,
      {
        label: 'Griffband',
        submenu: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => cmd(`griff${n}`))
      }
    ]
  })
  template.push({
    label: 'Fenster',
    submenu: [
      { role: 'minimize', label: 'Minimieren' },
      { role: 'zoom', label: 'Zoomen' },
      sep,
      cmd('splitOther'),
      cmd('openInOther'),
      ...(mac ? [sep, { role: 'front' as const, label: 'Alle nach vorne bringen' }] : [])
    ]
  })
  template.push({
    label: 'Hilfe',
    role: 'help',
    submenu: [cmd('help'), cmd('palette'), sep, cmd('bridgeRestart'), ...(mac ? [] : [sep, cmd('updateCheck'), cmd('about')])]
  })
  return Menu.buildFromTemplate(template)
}
