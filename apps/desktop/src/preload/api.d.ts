import type { RisApi } from '../shared/ipc'

declare global {
  interface Window {
    ris?: RisApi
  }
}
export {}
