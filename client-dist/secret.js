// The pop-up that takes a secret from the user (secret.go). The value goes
// straight from the text box to POST api/secret: never into the chat input,
// the draft autosave, localStorage, the WebSocket or the console.

(function () {
  var pending = [];
  var shown = null; // the request on screen

  var EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  var EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path d="M4 20L20 4"/></svg>';

  var dlg = document.createElement('dialog');
  dlg.id = 'secret-dialog';
  dlg.setAttribute('aria-labelledby', 'secret-title');
  dlg.innerHTML =
    '<form autocomplete="off">' +
    '<h2 id="secret-title">The agent asks for <code id="secret-name"></code></h2>' +
    '<p>Reason: <span id="secret-reason"></span></p>' +
    '<div class="secret-field">' +
    '<textarea id="secret-value" aria-label="Secret value" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" data-1p-ignore data-lpignore="true" placeholder="Enter your secret here.&#10;Multiple lines are accepted too."></textarea>' +
    // Dots by default (someone may see the screen); the eye shows what was typed.
    '<button type="button" id="secret-reveal" aria-pressed="false" aria-label="Show secret" title="Show secret">' + EYE + '</button>' +
    '</div>' +
    '<p class="secret-note">Not added to the chat or its saved log. The agent can still read it, so prefer a secret that can be rotated or a key that has limited scope.</p>' +
    '<p class="secret-note secret-warn" id="secret-short" hidden>Shorter than 8 characters, so copies of it in the chat will not be hidden.</p>' +
    '<p class="secret-note secret-warn" id="secret-insecure" hidden>This page is not on an encrypted connection (https), so others on the network could read what you send.</p>' +
    '<p class="secret-note secret-warn" id="secret-error" role="alert" hidden></p>' +
    '<div class="secret-actions">' +
    '<button type="button" id="secret-cancel">Cancel</button>' +
    '<button type="submit" id="secret-save" disabled>Save</button>' +
    '</div></form>';
  document.body.appendChild(dlg);

  function el(id) { return document.getElementById(id); }
  var value = el('secret-value');

  function reset() {
    value.value = '';
    value.disabled = false;
    el('secret-save').disabled = true;
    el('secret-cancel').disabled = false;
    el('secret-error').hidden = true;
    el('secret-short').hidden = true;
    setRevealed(false);
  }

  function setRevealed(on) {
    var btn = el('secret-reveal');
    value.classList.toggle('revealed', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.setAttribute('aria-label', on ? 'Hide secret' : 'Show secret');
    btn.title = on ? 'Hide secret' : 'Show secret';
    btn.innerHTML = on ? EYE_OFF : EYE;
  }

  function render() {
    var still = shown && pending.filter(function (r) { return r.id === shown.id; })[0];
    if (!still) {
      reset();
      shown = pending[0] || null;
    } else {
      shown = still;
    }
    if (!shown) {
      if (dlg.open) dlg.close();
      return;
    }
    // textContent: the agent wrote both.
    el('secret-name').textContent = shown.name;
    el('secret-reason').textContent = shown.reason;
    el('secret-insecure').hidden = window.isSecureContext;
    if (!dlg.open) {
      dlg.showModal();
      value.focus();
    }
  }

  function send(body) {
    var id = body.id;
    value.disabled = true;
    el('secret-save').disabled = true;
    el('secret-cancel').disabled = true;
    el('secret-error').hidden = true;
    fetch('api/secret', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(function (r) {
      // 404: another tab answered it first. Either way it is over.
      if (r.ok || r.status === 404) {
        pending = pending.filter(function (p) { return p.id !== id; });
        render();
        return;
      }
      return r.text().then(function (t) { throw new Error(t.trim()); });
    }).catch(function (e) {
      if (!shown || shown.id !== id) return;
      value.disabled = false;
      el('secret-save').disabled = !value.value;
      el('secret-cancel').disabled = false;
      el('secret-error').textContent = 'Not sent: ' + e.message;
      el('secret-error').hidden = false;
    });
  }

  // Matches redactMinLen in redact.go.
  function checkShort() {
    var n = value.value.trim().length;
    el('secret-short').hidden = !(n > 0 && n < 8);
  }
  value.addEventListener('input', function () {
    el('secret-save').disabled = !value.value.trim();
    checkShort();
  });
  el('secret-reveal').addEventListener('click', function () {
    setRevealed(!value.classList.contains('revealed'));
    value.focus();
  });
  el('secret-cancel').addEventListener('click', function () {
    if (shown) send({ id: shown.id, cancel: true });
  });
  dlg.querySelector('form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (shown && value.value.trim()) send({ id: shown.id, value: value.value });
  });
  // Esc would close the dialog while the agent still waits, and one stray
  // press would throw away a pasted key. Cancel is the way out.
  dlg.addEventListener('cancel', function (e) { e.preventDefault(); });
  dlg.addEventListener('close', function () { if (shown) render(); });
  // The page's own shortcuts, paste-to-attach and drag-and-drop must never see
  // what happens in here.
  ['keydown', 'keyup', 'keypress', 'input', 'paste', 'copy', 'cut', 'drop', 'dragover', 'dragenter'].forEach(function (t) {
    dlg.addEventListener(t, function (e) { e.stopPropagation(); });
  });

  // Focus can be outside the dialog (a click beside it), and the page's paste
  // handler would then put the secret in the chat input. Caught on the way
  // down, before any page handler; the user pastes again into the box.
  ['paste', 'drop', 'dragover'].forEach(function (t) {
    window.addEventListener(t, function (e) {
      if (!dlg.open || e.target === value) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (t === 'paste') value.focus();
    }, true);
  });

  window.handleSecretPending = function (requests) {
    pending = requests || [];
    render();
  };
})();
