// HTML pages for passkey login, registration and account. Styled after the landing page.
// The pages are served under a strict CSP: no inline scripts, no inline styles.

export type LoginMode = 'login' | 'account' | 'unavailable'

export interface LoginState {
  mode: LoginMode
  next: string
  passkeys?: number
  notice?: string
  /** login: false hides the registration form (all places taken) */
  registration?: boolean
  /** account: user name and admin flag */
  name?: string
  admin?: boolean
  /** account of an admin: accounts in use and the cap */
  users?: number
  maxUsers?: number
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

interface PageOptions {
  title: string
  body: string
  next?: string
  script: boolean
}

function passkeyCount(count: number): string {
  return count === 1 ? '1 Passkey eingerichtet' : `${count} Passkeys eingerichtet`
}

function button(mode: string, label: string, variant: 'button-primary' | 'button-outline'): string {
  return `<button type="button" class="button ${variant}" data-passkey="${mode}">${escapeHtml(label)}</button>`
}

function layout(options: PageOptions): string {
  const mainAttributes = options.next === undefined ? '' : ` data-next="${escapeHtml(options.next)}"`
  const script = options.script ? '\n  <script type="module" src="/login/passkey.js"></script>' : ''
  return `<!doctype html>
<html lang="de-AT">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="theme-color" content="#f8f6f1">
  <meta name="robots" content="noindex">
  <title>${escapeHtml(options.title)} – LexNav</title>
  <link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/login/style.css">${script}
</head>
<body>
  <a class="skip" href="#inhalt">Zum Inhalt</a>
  <header class="site-header">
    <div class="shell header-inner">
      <a class="wordmark" href="/">
        <img src="/assets/logo-mark-black.svg" height="27" width="23" alt="">
        LexNav
      </a>
    </div>
  </header>

  <main id="inhalt" class="login-main"${mainAttributes}>
    <div class="shell">
      <section class="card" aria-labelledby="login-title">
${options.body}
      </section>
      <p class="back-link"><a href="/">Zur Startseite</a></p>
    </div>
  </main>
</body>
</html>
`
}

function statusRegion(): string {
  return '<p id="status" role="alert" aria-live="polite"></p>'
}

function noticeRegion(notice: string | undefined): string {
  if (notice === undefined || notice === '') return ''
  return `        <p class="notice" role="status">${escapeHtml(notice)}</p>\n`
}

export function loginPage(state: LoginState): string {
  const notice = noticeRegion(state.notice)
  let heading: string
  let content: string

  switch (state.mode) {
    case 'login': {
      heading = 'Bei LexNav anmelden'
      const register = state.registration === false
        ? `        <div class="register">
          <h2>Neues Konto</h2>
          <p class="hint">Die Registrierung ist derzeit geschlossen: Alle Plätze sind vergeben.</p>
        </div>`
        : `        <form class="register" id="register-form" novalidate>
          <h2>Neues Konto</h2>
          <p class="hint">Kostenlos und ohne Passwort: Wähle einen Benutzernamen und lege einen Passkey an. Mit Konto speicherst du Markierungen, Projekte und Beobachtungen.</p>
          <label for="name">Benutzername</label>
          <input id="name" name="name" type="text" required minlength="3" maxlength="32" autocomplete="username" autocapitalize="none" spellcheck="false" aria-describedby="name-hint">
          <p class="hint" id="name-hint">3 bis 32 Zeichen: Buchstaben, Ziffern, Leerzeichen, Punkt, Binde- oder Unterstrich.</p>
          ${button('register', 'Konto mit Passkey erstellen', 'button-outline')}
        </form>`
      content = `        <p class="lead">Melde dich mit deinem Passkey an. Ein Passwort brauchst du dafür nicht.</p>
        <div class="actions">
          ${button('login', 'Mit Passkey anmelden', 'button-primary')}
        </div>
${register}
        <p class="hint anon"><a href="${escapeHtml(state.next)}">Ohne Anmeldung weiter zur App</a></p>`
      break
    }
    case 'account': {
      heading = 'Angemeldet'
      const who = state.name
        ? `        <p class="lead account-name">Benutzername: <strong>${escapeHtml(state.name)}</strong>${state.admin ? ' (Administration)' : ''}</p>\n`
        : ''
      const seats = state.admin && state.users !== undefined && state.maxUsers !== undefined
        ? `        <p class="hint">${escapeHtml(`${state.users} von ${state.maxUsers} Konten vergeben.`)}</p>\n`
        : ''
      const count =
        state.passkeys === undefined || !Number.isFinite(state.passkeys)
          ? ''
          : `        <p class="lead passkey-count">${escapeHtml(passkeyCount(Math.trunc(state.passkeys)))}</p>\n`
      content = `${who}${seats}${count}        <div class="actions">
          <a class="button button-primary" href="${escapeHtml(state.next)}">Zur App <span aria-hidden="true">↗</span></a>
        </div>
        <div class="add-device">
          <p class="hint">Weiteres Gerät hinzufügen legt einen zusätzlichen Passkey für dein Konto auf diesem oder einem anderen Gerät an.</p>
          ${button('add', 'Weiteres Gerät hinzufügen', 'button-outline')}
        </div>
        <div class="session-actions">
          <form method="post" action="/logout">
            <button type="submit" class="button button-outline">Abmelden</button>
          </form>
          <form method="post" action="/logout">
            <input type="hidden" name="everywhere" value="1">
            <button type="submit" class="button button-text">Auf allen Geräten abmelden</button>
          </form>
        </div>
        <form class="delete-account" method="post" action="/account/delete">
          <h2>Konto löschen</h2>
          <p class="hint">Löscht dein Konto, alle Passkeys und deine gespeicherten Markierungen, Projekte und Einstellungen. Das lässt sich nicht rückgängig machen. Exportiere deine Daten vorher in der App, wenn du sie behalten willst.</p>
          <label class="check"><input type="checkbox" name="confirm" value="1" required> Ja, mein Konto endgültig löschen</label>
          <button type="submit" class="button button-danger">Konto löschen</button>
        </form>`
      break
    }
    case 'unavailable':
      heading = 'Anmeldung nicht verfügbar'
      content = `        <p class="lead">Für die Anmeldung ist auf diesem Server kein Speicher eingerichtet. Wende dich an die Betreiberin oder den Betreiber von LexNav.</p>`
      break
  }

  const body = `        <h1 id="login-title">${heading}</h1>
${content}
${notice}        ${statusRegion()}
        <noscript>Passkeys benötigen JavaScript.</noscript>`

  return layout({
    title: heading,
    body,
    next: state.next,
    script: state.mode !== 'unavailable'
  })
}

export function messagePage(title: string, message: string): string {
  const body = `        <h1 id="login-title">${escapeHtml(title)}</h1>
        <p class="lead">${escapeHtml(message)}</p>`
  return layout({ title, body, script: false })
}

export const LOGIN_CSS = String.raw`@font-face {
  font-family: "DM Sans";
  src: url("/fonts/dm-sans.woff2") format("woff2");
  font-weight: 400 700;
  font-display: swap;
}

@font-face {
  font-family: "Instrument Serif";
  src: url("/fonts/instrument-serif.woff2") format("woff2");
  font-display: swap;
}

:root {
  color-scheme: light dark;
  --paper: #f8f6f1;
  --card: #fbf9f4;
  --ink: #23221f;
  --muted: #605b52;
  --rule: #ded8ce;
  --gold: #efb75b;
  --ochre: #825108;
  --focus: #9a5d00;
  --notice-bg: #f5eee1;
  --notice-rule: #e3d2b6;
  --error: #9b2c1c;
  --button-outline: #d3cbbe;
  --button-hover: #eee8dd;
  --primary-bg: #23221f;
  --primary-hover: #464039;
  --primary-ink: #fffaf0;
  --sans: "DM Sans", system-ui, sans-serif;
  --serif: "Instrument Serif", Georgia, serif;
}

@media (prefers-color-scheme: dark) {
  :root {
    --paper: #1c1b19;
    --card: #252421;
    --ink: #f1ece2;
    --muted: #bdb5a7;
    --rule: #3d3a34;
    --ochre: #f0c27a;
    --focus: #f6bf66;
    --notice-bg: #2f2c26;
    --notice-rule: #554c3a;
    --error: #ffab9b;
    --button-outline: #5a544b;
    --button-hover: #35322c;
    --primary-bg: #f1ece2;
    --primary-hover: #d9d2c4;
    --primary-ink: #1c1b19;
  }

  .wordmark img { filter: invert(1); }
}

*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }

body {
  min-height: 100vh;
  min-height: 100dvh;
  margin: 0;
  display: flex;
  flex-direction: column;
  background: var(--paper);
  color: var(--ink);
  font: 400 1rem/1.6 var(--sans);
  -webkit-font-smoothing: antialiased;
}

a { color: inherit; }
p, h1 { margin: 0; }
button { font: inherit; }
img { display: block; max-width: 100%; }
:focus-visible { outline: 2px solid var(--focus); outline-offset: 4px; }

.shell {
  width: min(1120px, calc(100% - 88px));
  margin-inline: auto;
}

.skip {
  position: fixed;
  inset: .75rem auto auto .75rem;
  z-index: 3;
  transform: translateY(-160%);
  border-radius: .4rem;
  padding: .6rem 1rem;
  background: var(--ink);
  color: var(--paper);
}

.skip:focus { transform: none; }

.site-header { border-bottom: 1px solid var(--rule); }

.header-inner {
  min-height: 73px;
  display: flex;
  align-items: center;
}

.wordmark {
  display: inline-flex;
  align-items: center;
  gap: .55rem;
  font-size: 1.38rem;
  font-weight: 700;
  letter-spacing: -.075em;
  text-decoration: none;
}

.wordmark img { object-fit: contain; }

.login-main {
  flex: 1;
  display: grid;
  align-content: start;
  padding-block: clamp(2rem, 8vh, 5rem);
}

.card {
  width: min(440px, 100%);
  margin-inline: auto;
  padding: clamp(1.5rem, 5vw, 2.6rem);
  border: 1px solid var(--rule);
  border-radius: 12px;
  background: var(--card);
  text-align: center;
}

h1 {
  margin-bottom: 1rem;
  font-family: var(--serif);
  font-weight: 400;
  font-size: clamp(2.6rem, 9vw, 3.5rem);
  line-height: .95;
  letter-spacing: -.027em;
  text-wrap: balance;
}

.lead, .hint {
  color: var(--muted);
  font-size: .98rem;
  line-height: 1.55;
  text-wrap: pretty;
}

.passkey-count {
  margin-bottom: 1.4rem;
  color: var(--ink);
  font-weight: 600;
}

.notice {
  margin-top: 1.25rem;
  padding: .7rem .9rem;
  border: 1px solid var(--notice-rule);
  border-radius: 8px;
  background: var(--notice-bg);
  font-size: .92rem;
  text-align: left;
}

.actions, .add-device, .session-actions {
  display: grid;
  gap: .6rem;
  margin-top: 1.5rem;
}

.add-device {
  margin-top: 2rem;
  padding-top: 1.5rem;
  border-top: 1px solid var(--rule);
}

.session-actions {
  margin-top: 1.75rem;
  padding-top: 1.25rem;
  border-top: 1px solid var(--rule);
}

.session-actions form { display: grid; }

.register, .delete-account {
  display: grid;
  gap: .6rem;
  margin-top: 2rem;
  padding-top: 1.5rem;
  border-top: 1px solid var(--rule);
  text-align: left;
}

.register h2, .delete-account h2 {
  margin: 0;
  font: 600 1.05rem/1.3 var(--sans);
}

.register label { font-weight: 600; }

.register input[type="text"] {
  width: 100%;
  min-height: 48px;
  padding: .55rem .8rem;
  border: 1px solid var(--button-outline);
  border-radius: 8px;
  background: var(--card);
  color: var(--ink);
  font: inherit;
}

.check { display: flex; gap: .6rem; align-items: flex-start; }
.check input { margin-top: .35rem; }

.anon { margin-top: 1.5rem; }

.button-danger {
  border: 1px solid var(--error);
  background: transparent;
  color: var(--error);
}

.button-danger:hover { background: var(--button-hover); }

.button {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  gap: .7rem;
  width: 100%;
  min-height: 48px;
  padding: .55rem 1.05rem;
  border: 1px solid transparent;
  border-radius: .45rem;
  font-size: .95rem;
  font-weight: 700;
  line-height: 1.25;
  text-align: center;
  text-decoration: none;
  cursor: pointer;
  transition: background-color .18s ease, border-color .18s ease;
}

.button:disabled { opacity: .6; cursor: progress; }
.button span { font-size: 1.1em; }
.button-outline { border-color: var(--button-outline); background: transparent; color: var(--ink); }
.button-outline:hover, .button-text:hover { background-color: var(--button-hover); }
.button-primary { background: var(--primary-bg); color: var(--primary-ink); }
.button-primary:hover { background: var(--primary-hover); }
.button-text { background: transparent; color: var(--muted); text-decoration: underline; text-underline-offset: .2em; }

#status {
  min-height: 1.5em;
  margin-top: 1.1rem;
  color: var(--error);
  font-size: .92rem;
  text-align: left;
}

noscript {
  display: block;
  margin-top: 1rem;
  color: var(--error);
  font-size: .92rem;
}

.back-link {
  margin-top: 1.5rem;
  color: var(--muted);
  font-size: .9rem;
  text-align: center;
}

.back-link a { font-weight: 600; text-decoration: underline; text-underline-offset: .15em; }
.back-link a:hover { color: var(--ink); }

.skip, .back-link a { outline-offset: 3px; }

@media (max-width: 600px) {
  .shell { width: calc(100% - 36px); }
  .header-inner { min-height: 62px; }
  .login-main { padding-block: 1.5rem; }
  .card { border-radius: 10px; }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; }
}
`

export const LOGIN_JS = String.raw`// LexNav passkey login, registration and add-device flow. Vanilla browser module, no dependencies.
// Served at /login/passkey.js. Server endpoints: POST /login/options, POST /login/verify.

const PASSKEY_ERROR = 'Der Passkey-Vorgang wurde abgebrochen oder ist fehlgeschlagen. Bitte versuche es erneut.';
const NO_CREDENTIAL_ERROR = 'Es wurde kein Passkey zurückgegeben. Bitte versuche es erneut.';
const UNSUPPORTED_ERROR = 'Passkeys sind in diesem Browser nicht verfügbar.';
const NAME_ERROR = 'Bitte gib einen Benutzernamen mit 3 bis 32 Zeichen ein.';

const statusEl = document.getElementById('status');
const mainEl = document.querySelector('main');

function setStatus(text) {
  if (statusEl) {
    statusEl.textContent = text;
  }
}

function fromBase64Url(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toBase64Url(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeCredentialList(list) {
  return list.map(function (entry) {
    return Object.assign({}, entry, { id: fromBase64Url(entry.id) });
  });
}

function decodeOptions(publicKey) {
  const options = Object.assign({}, publicKey, { challenge: fromBase64Url(publicKey.challenge) });
  if (publicKey.user) {
    options.user = Object.assign({}, publicKey.user, { id: fromBase64Url(publicKey.user.id) });
  }
  if (publicKey.excludeCredentials) {
    options.excludeCredentials = decodeCredentialList(publicKey.excludeCredentials);
  }
  if (publicKey.allowCredentials) {
    options.allowCredentials = decodeCredentialList(publicKey.allowCredentials);
  }
  return options;
}

function encodeCredential(credential, isAssertion) {
  const response = credential.response;
  const encodedResponse = { clientDataJSON: toBase64Url(response.clientDataJSON) };

  if (isAssertion) {
    encodedResponse.authenticatorData = toBase64Url(response.authenticatorData);
    encodedResponse.signature = toBase64Url(response.signature);
    encodedResponse.userHandle = response.userHandle ? toBase64Url(response.userHandle) : null;
  } else {
    encodedResponse.attestationObject = toBase64Url(response.attestationObject);
    encodedResponse.transports = typeof response.getTransports === 'function' ? response.getTransports() : [];
  }

  return {
    id: credential.id,
    rawId: toBase64Url(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment ?? null,
    clientExtensionResults: credential.getClientExtensionResults(),
    response: encodedResponse
  };
}

async function postJson(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(function () { return {}; });
  if (!response.ok) {
    throw new Error(data.error || PASSKEY_ERROR);
  }
  return data;
}

function messageFor(error) {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return PASSKEY_ERROR;
  }
  return error && error.message ? error.message : PASSKEY_ERROR;
}

async function runPasskey(button) {
  const mode = button.dataset.passkey;
  const next = mainEl && mainEl.dataset.next ? mainEl.dataset.next : '/app';
  const isAssertion = mode === 'login';

  const request = { mode: mode };
  if (mode === 'register') {
    const input = document.getElementById('name');
    const name = input ? input.value.trim() : '';
    if (name.length < 3 || name.length > 32) {
      setStatus(NAME_ERROR);
      if (input) input.focus();
      return;
    }
    request.name = name;
  }

  button.disabled = true;
  setStatus('');
  try {
    const { challenge, publicKey } = await postJson('/login/options', request);
    const options = decodeOptions(publicKey);
    const credential = isAssertion
      ? await navigator.credentials.get({ publicKey: options })
      : await navigator.credentials.create({ publicKey: options });
    if (!credential) {
      throw new Error(NO_CREDENTIAL_ERROR);
    }
    const result = await postJson('/login/verify', {
      challenge: challenge,
      mode: mode,
      next: next,
      credential: encodeCredential(credential, isAssertion)
    });
    window.location.assign(result.redirect);
  } catch (error) {
    setStatus(messageFor(error));
  } finally {
    button.disabled = false;
  }
}

const registerForm = document.getElementById('register-form');
if (registerForm) {
  registerForm.addEventListener('submit', function (event) {
    event.preventDefault();
    const button = registerForm.querySelector('[data-passkey="register"]');
    if (button && !button.disabled) button.click();
  });
}

document.querySelectorAll('[data-passkey]').forEach(function (button) {
  button.addEventListener('click', function () {
    if (!window.PublicKeyCredential) {
      setStatus(UNSUPPORTED_ERROR);
      return;
    }
    runPasskey(button);
  });
});
`
