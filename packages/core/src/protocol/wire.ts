// The envelope of the line-delimited JSON-RPC between a UI and the core (docs/DESIGN.md
// „Frontend ↔ Bridge ↔ ris_core“, same as packages/ris_core/src/ris_core/bridge.py):
//
//   request       {"id": "7", "op": "search", "data": {...}}       client → core
//   event         {"id": "7", "event": ...}                        0…n times before the final reply
//   result        {"id": "7", "result": ...}                       final
//   error         {"id": "7", "error": "…", "error_type": "…"}     final (with "source" on outages)
//   cancel        {"cancel": "7"}                                  client → core, no reply
//
// One JSON object per line, UTF-8. Text offsets in the unit chosen with hello (utf16 | codepoint).

export const PROTOCOL = 1

/** Request ids are strings in every client; JSON allows numbers and null as well. */
export type RequestId = string | number | null

export interface RequestMessage<O extends string = string, D = unknown> {
  id: RequestId
  op: O
  data?: D
}

export interface CancelMessage {
  cancel: RequestId
}

export type ClientMessage = RequestMessage | CancelMessage

export interface EventMessage<E = unknown> {
  id: RequestId
  event: E
}

export interface ResultMessage<R = unknown> {
  id: RequestId
  result: R
}

/** Error types the Python core sends: its exception class names. Clients show `error` and
 * react to `SourceUnavailable` (outage notice per source) and `ProtocolError`. */
export type ErrorType =
  | 'ProtocolError'
  | 'ValueError'
  | 'KeyError'
  | 'TypeError'
  | 'SourceUnavailable'
  | 'RisError'
  | 'EurLexError'
  | 'UserDataError'
  | 'NotPorted'
  | (string & {})

export interface ErrorMessage {
  id: RequestId
  error: string
  error_type: ErrorType
  /** with error_type SourceUnavailable: the source shown to the user ("Findok", "RIS", …) */
  source?: string
}

export type ServerMessage = EventMessage | ResultMessage | ErrorMessage

export function isFinal(msg: ServerMessage): msg is ResultMessage | ErrorMessage {
  return 'result' in msg || 'error' in msg
}
