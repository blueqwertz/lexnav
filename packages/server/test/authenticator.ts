// A software passkey for tests: "none" attestation, ES256, user verification set – what a
// platform authenticator answers to navigator.credentials.create/get, encoded like LOGIN_JS.

import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto'

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor> | Record<string, unknown>

function head(major: number, n: number): Buffer {
  if (n < 24) return Buffer.from([(major << 5) | n])
  if (n < 256) return Buffer.from([(major << 5) | 24, n])
  if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255])
  const b = Buffer.alloc(5)
  b[0] = (major << 5) | 26
  b.writeUInt32BE(n, 1)
  return b
}

function cbor(v: Cbor): Buffer {
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v)
  if (typeof v === 'string') return Buffer.concat([head(3, Buffer.byteLength(v)), Buffer.from(v)])
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), Buffer.from(v)])
  const entries = v instanceof Map ? [...v.entries()] : Object.entries(v)
  return Buffer.concat([head(5, entries.length), ...entries.flatMap(([k, x]) => [cbor(k as Cbor), cbor(x as Cbor)])])
}

const b64 = (b: Uint8Array | string) => Buffer.from(b).toString('base64url')

export class SoftPasskey {
  readonly id = randomBytes(16)
  private readonly key: KeyObject
  private readonly pub: { x: Buffer; y: Buffer }
  private counter = 0
  userHandle = ''
  private readonly rpId: string
  private readonly origin: string

  constructor(rpId: string, origin: string) {
    this.rpId = rpId
    this.origin = origin
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    this.key = privateKey
    const jwk = publicKey.export({ format: 'jwk' })
    this.pub = { x: Buffer.from(jwk.x!, 'base64url'), y: Buffer.from(jwk.y!, 'base64url') }
  }

  private authData(attested: boolean): Buffer {
    const rpHash = createHash('sha256').update(this.rpId).digest()
    const flags = 0x01 | 0x04 | (attested ? 0x40 : 0)
    const count = Buffer.alloc(4)
    count.writeUInt32BE(++this.counter)
    if (!attested) return Buffer.concat([rpHash, Buffer.from([flags]), count])
    const cose = cbor(new Map<Cbor, Cbor>([[1, 2], [3, -7], [-1, 1], [-2, this.pub.x], [-3, this.pub.y]]))
    const len = Buffer.from([this.id.length >> 8, this.id.length & 255])
    return Buffer.concat([rpHash, Buffer.from([flags]), count, Buffer.alloc(16), len, this.id, cose])
  }

  private clientData(type: string, challenge: string, origin = this.origin): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }))
  }

  /** answer to navigator.credentials.create({publicKey}) */
  create(publicKey: { challenge: string; user: { id: string } }, origin?: string): Record<string, unknown> {
    this.userHandle = publicKey.user.id
    const attestationObject = cbor({ fmt: 'none', attStmt: {}, authData: this.authData(true) })
    return {
      id: b64(this.id), rawId: b64(this.id), type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
      response: { clientDataJSON: b64(this.clientData('webauthn.create', publicKey.challenge, origin)), attestationObject: b64(attestationObject), transports: ['internal'] }
    }
  }

  /** answer to navigator.credentials.get({publicKey}) */
  get(publicKey: { challenge: string }, origin?: string): Record<string, unknown> {
    const authData = this.authData(false)
    const clientData = this.clientData('webauthn.get', publicKey.challenge, origin)
    const signature = sign('sha256', Buffer.concat([authData, createHash('sha256').update(clientData).digest()]), this.key)
    return {
      id: b64(this.id), rawId: b64(this.id), type: 'public-key', clientExtensionResults: {}, authenticatorAttachment: 'platform',
      response: { clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(signature), userHandle: this.userHandle || null }
    }
  }
}
