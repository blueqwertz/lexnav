import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

export async function readInvite(base) {
  const inviteFile = process.env.LEXNAV_TEST_INVITE_FILE
  assert.ok(inviteFile, 'LEXNAV_TEST_INVITE_FILE muss auf eine frische Einladung für ein Wegwerfkonto zeigen.')
  const invite = URL.parse((await readFile(inviteFile, 'utf8')).trim())
  assert.ok(invite?.origin === base.origin && invite.pathname === '/account/passkey/enroll' && invite.hash.startsWith('#invite.'),
    'Die Passkey-Einladung muss für die konfigurierte Vorschau ausgestellt sein.')
  return invite
}

export async function virtualAuthenticator(page) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true
    }
  })
  return { cdp, authenticatorId }
}

export async function enroll(page, invite) {
  await page.goto(new URL(invite.pathname, invite.origin).href)
  // Keep the one-time link out of Playwright's navigation logs.
  await page.evaluate((hash) => { location.hash = hash }, invite.hash)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Passkey einrichten' }).click()
  await page.waitForURL((url) => url.origin === invite.origin && url.pathname === '/')
}

export async function longPress(page, target) {
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  const cdp = await page.context().newCDPSession(page)
  try {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }]
    })
    try {
      await page.getByRole('dialog', { name: 'Absatz markieren' }).waitFor()
    } finally {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
  } finally {
    await cdp.detach()
  }
}
