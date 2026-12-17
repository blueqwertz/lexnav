import { CancelledError, RpcError, type Transport } from './rpc'

export type Connection = 'connecting' | 'connected' | 'disconnected'

export const SERVER_DISCONNECTED = 'Verbindung zum LexNav-Server unterbrochen.'
/** Close code the server uses when the session is missing or invalid. */
export const UNAUTHORIZED_CLOSE = 4401
const CONNECT_TIMEOUT = 8_000

function redirectToLogin(): void {
  if (typeof window === 'undefined' || !window.location) return
  window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`)
}

export class WebSocketTransport implements Transport {
  private socket: WebSocket | undefined
  private state: Connection = 'connecting'
  private retry = 1_000
  private pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  private events = new Set<(id: string, event: unknown) => void>()
  private connections = new Set<(state: Connection) => void>()

  constructor(
    private url: string,
    private openSocket = (url: string) => new WebSocket(url),
    private onUnauthorized: () => void = redirectToLogin
  ) {}

  onConnection(listener: (state: Connection) => void): () => void {
    this.connections.add(listener)
    listener(this.state)
    if (!this.socket) this.connect()
    return () => this.connections.delete(listener)
  }

  onEvent(listener: (id: string, event: unknown) => void): () => void {
    this.events.add(listener)
    return () => this.events.delete(listener)
  }

  call(id: string, op: string, data: unknown): Promise<unknown> {
    const socket = this.socket
    if (this.state !== 'connected' || !socket) {
      return Promise.reject(new RpcError(SERVER_DISCONNECTED, 'BridgeDown', op))
    }
    return new Promise((resolve, reject) => {
      try {
        socket.send(JSON.stringify({ id, op, data }))
        this.pending.set(id, { resolve, reject })
      } catch {
        reject(new RpcError(SERVER_DISCONNECTED, 'BridgeDown', op))
      }
    })
  }

  cancel(id: string): void {
    const request = this.pending.get(id)
    if (!request) return
    this.pending.delete(id)
    request.reject(new CancelledError())
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ cancel: id }))
  }

  private setState(state: Connection): void {
    this.state = state
    for (const listener of this.connections) listener(state)
  }

  private connect(): void {
    const socket = this.openSocket(this.url)
    this.socket = socket
    const deadline = setTimeout(() => socket.close(), CONNECT_TIMEOUT)
    socket.addEventListener('open', () => {
      clearTimeout(deadline)
      this.retry = 1_000
      this.setState('connected')
    })
    socket.addEventListener('message', (message) => {
      if (this.socket === socket && typeof message.data === 'string') this.receive(message.data)
    })
    socket.addEventListener('close', (event) => {
      clearTimeout(deadline)
      this.setState('disconnected')
      for (const request of this.pending.values()) request.reject(new RpcError(SERVER_DISCONNECTED, 'BridgeDown'))
      this.pending.clear()
      if (event.code === UNAUTHORIZED_CLOSE) {
        this.onUnauthorized()
        return
      }
      setTimeout(() => this.connect(), this.retry)
      this.retry = Math.min(this.retry * 2, 15_000)
    })
  }

  private receive(message: string): void {
    let reply: unknown
    try {
      reply = JSON.parse(message)
    } catch {
      return
    }
    if (!reply || typeof reply !== 'object' || !('id' in reply) || typeof reply.id !== 'string') return
    const id = reply.id
    const request = this.pending.get(id)
    if (!request) return
    if ('event' in reply) {
      for (const listener of this.events) listener(id, reply.event)
    } else if ('error' in reply) {
      this.pending.delete(id)
      const type = 'error_type' in reply && typeof reply.error_type === 'string' ? reply.error_type : ''
      request.reject(type === 'Cancelled' ? new CancelledError() : new RpcError(String(reply.error), type))
    } else if ('result' in reply) {
      this.pending.delete(id)
      request.resolve(reply.result)
    }
  }
}
