/**
 * The Cloudflare Turnstile bot check, run in a frame of its own.
 *
 * The website and both apps embed this page and receive the token by
 * postMessage (src/components/CaptchaCheck.tsx). It is a separate document so
 * that Cloudflare's script is allowed here and nowhere in the app's own policy,
 * and so the apps, whose pages load from capacitor://localhost and
 * https://localhost, can pass a check that is bound to finatrix.co.
 *
 * It holds no secret and verifies nothing: Supabase checks the token.
 */
(function () {
  'use strict';

  // Who may be handed a token. Keep equal to frame-ancestors in public/_headers.
  var PARENTS = [window.location.origin, 'https://localhost', 'capacitor://localhost'];

  var params = new URLSearchParams(window.location.search);
  var parentOrigin = params.get('parent');
  var siteKey = params.get('sitekey');
  if (window.parent === window || PARENTS.indexOf(parentOrigin) === -1 || !siteKey) return;

  function send(type, token) {
    window.parent.postMessage({ source: 'fx-turnstile', type: type, token: token }, parentOrigin);
  }

  var theme = params.get('theme') === 'light' ? 'light' : 'dark';
  // A frame whose colour scheme differs from its parent's is painted opaque.
  document.documentElement.style.colorScheme = theme;
  send('ready');

  window.fxTurnstileLoad = function () {
    window.turnstile.render('#fx-check', {
      sitekey: siteKey,
      theme: theme,
      size: params.get('size') === 'compact' ? 'compact' : 'flexible',
      'response-field': false,
      callback: function (token) { send('token', token); },
      'expired-callback': function () { send('expired'); },
      'timeout-callback': function () { send('expired'); },
      // Returning true tells Turnstile the error is handled here.
      'error-callback': function () { send('error'); return true; },
    });
  };

  var script = document.createElement('script');
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=fxTurnstileLoad';
  script.async = true;
  script.onerror = function () { send('unavailable'); };
  document.head.appendChild(script);
})();
