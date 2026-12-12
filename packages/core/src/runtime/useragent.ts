// The one User-Agent of every request the core sends (launch plan 1.4): honest and
// identifiable instead of a browser string (port of ris_core/useragent.py).

import metadata from '../../package.json' with { type: 'json' }

export const PRODUCT = 'LexNav'
export const BOT_URL = 'https://lexnav.at/bot'
export const { version: VERSION } = metadata
export const USER_AGENT = `${PRODUCT}/${VERSION} (+${BOT_URL})`
