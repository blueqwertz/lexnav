const button = document.querySelector('#passkey');
const status = document.querySelector('#status');
const mode = button.dataset.mode;
const consent = document.querySelector('#consent');
let token;

function readLink() {
  const [kind, nextToken] = location.hash.slice(1).split('.');
  token = nextToken;
  if (location.hash) history.replaceState(null, '', location.pathname);
  if (consent) {
    consent.checked = false;
    document.querySelector('#consent-info').hidden = kind !== 'invite';
  }
  status.textContent = '';
}

readLink();
window.addEventListener('hashchange', readLink);

function decode(value) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}

function encode(value) {
  return btoa(Array.from(new Uint8Array(value), byte => String.fromCharCode(byte)).join(''))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function post(path, fields) {
  const response = await fetch('/account/passkey/' + path, {
    method: 'POST',
    body: new URLSearchParams(fields),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

button.addEventListener('click', async () => {
  if (!window.PublicKeyCredential) {
    status.textContent = 'Passkeys sind in diesem Browser nicht verfügbar.';
    return;
  }
  if (mode === 'enroll' && !token) {
    status.textContent = 'Öffne den vollständigen Einladungs- oder Wiederherstellungslink.';
    return;
  }
  button.disabled = true;
  status.textContent = '';
  try {
    const { challenge, publicKey } = await post('options', {
      mode, token: token ?? '', consent: consent?.checked ? 'yes' : '',
    });
    publicKey.challenge = decode(publicKey.challenge);
    if (publicKey.user) publicKey.user.id = decode(publicKey.user.id);
    for (const descriptor of publicKey.excludeCredentials ?? []) descriptor.id = decode(descriptor.id);
    const credential = mode === 'login'
      ? await navigator.credentials.get({ publicKey })
      : await navigator.credentials.create({ publicKey });
    const response = { clientDataJSON: encode(credential.response.clientDataJSON) };
    if (mode === 'login') {
      response.authenticatorData = encode(credential.response.authenticatorData);
      response.signature = encode(credential.response.signature);
      response.userHandle = credential.response.userHandle && encode(credential.response.userHandle);
    } else {
      response.attestationObject = encode(credential.response.attestationObject);
    }
    const { redirect } = await post('verify', {
      challenge, credential: JSON.stringify({
        id: credential.id, rawId: encode(credential.rawId), type: credential.type, response,
      }),
    });
    location.assign(redirect);
  } catch (error) {
    status.textContent = error instanceof DOMException
      ? 'Passkey-Vorgang konnte nicht abgeschlossen werden. Bitte versuche es erneut.'
      : error.message;
  } finally {
    button.disabled = false;
  }
});
