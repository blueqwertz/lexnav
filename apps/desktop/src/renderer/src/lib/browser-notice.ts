const key = 'lexnav.web-notice'
const version = '1'

export function browserNoticeSeen(): boolean {
  try {
    return localStorage.getItem(key) === version
  } catch {
    return false
  }
}

export function acknowledgeBrowserNotice(): void {
  try {
    localStorage.setItem(key, version)
  } catch {
    // With storage disabled, the welcome dialog will return on reload.
  }
}
