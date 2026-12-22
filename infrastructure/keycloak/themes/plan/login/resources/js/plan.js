/* Plane login theme: theme toggle, password visibility and the six-cell one-time code. No dependencies. */
/* global document, window */
(function () {
  'use strict';

  var KEY = 'plan-theme';
  var root = document.documentElement;

  function stored() {
    try {
      var v = window.localStorage.getItem(KEY);
      if (v === 'dark' || v === 'light') return v;
    } catch {
      /* storage blocked: fall through */
    }
    var m = /(?:^|; )plan-theme=([^;]*)/.exec(document.cookie);
    if (m && (m[1] === 'dark' || m[1] === 'light')) return m[1];
    return 'light';
  }

  // Applied immediately (this script runs in <head>) so the first paint already has the right theme.
  root.setAttribute('data-theme', stored());

  function onReady(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  function bindTheme() {
    var button = document.querySelector('[data-plan-theme]');
    if (!button) return;
    button.addEventListener('click', function () {
      var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      root.setAttribute('data-theme', next);
      try {
        window.localStorage.setItem(KEY, next);
      } catch {
        /* not persisted: the choice still applies to this page */
      }
    });
  }

  function bindPasswordToggles() {
    var buttons = document.querySelectorAll('[data-password-toggle]');
    Array.prototype.forEach.call(buttons, function (button) {
      button.addEventListener('click', function () {
        var input = document.getElementById(button.getAttribute('aria-controls'));
        var icon = button.children.item(0);
        if (!input) return;
        var hidden = input.type === 'password';
        input.type = hidden ? 'text' : 'password';
        if (icon) icon.className = hidden ? button.dataset.iconHide : button.dataset.iconShow;
        button.setAttribute(
          'aria-label',
          hidden ? button.dataset.labelHide : button.dataset.labelShow,
        );
      });
    });
  }

  // One-time code: six cells that mirror into the real input, which stays in the form (and is what is submitted).
  function enhanceOtp(host) {
    var input = host.querySelector('input');
    if (!input) return;
    var length = parseInt(host.getAttribute('data-length') || '6', 10);
    var invalid = input.getAttribute('aria-invalid') === 'true';
    var box = document.createElement('div');
    box.className = 'x-otpbox';
    box.setAttribute('role', 'group');
    box.setAttribute('dir', 'ltr');
    var label = document.querySelector('label[for="' + input.id + '"]');
    if (label) box.setAttribute('aria-label', label.textContent.trim());
    if (invalid) box.setAttribute('data-invalid', 'true');
    var cells = [];

    function sync() {
      input.value = cells
        .map(function (c) {
          return c.value;
        })
        .join('');
    }
    function fill(from, digits) {
      var i = from;
      for (var k = 0; k < digits.length && i < length; k++, i++) cells[i].value = digits.charAt(k);
      sync();
      cells[Math.min(i, length - 1)].focus();
    }

    for (var n = 0; n < length; n++) {
      (function (index) {
        var cell = document.createElement('input');
        cell.type = 'text';
        cell.className = 'x-cell';
        cell.inputMode = 'numeric';
        cell.autocomplete = index === 0 ? 'one-time-code' : 'off';
        cell.maxLength = 1;
        cell.setAttribute('aria-label', index + 1 + ' / ' + length);
        if (invalid) cell.setAttribute('aria-invalid', 'true');
        cell.addEventListener('input', function () {
          var digits = cell.value.replace(/\D/g, '');
          cell.value = '';
          if (digits) fill(index, digits);
          else sync();
        });
        cell.addEventListener('keydown', function (e) {
          if (e.key === 'Backspace' && !cell.value && index > 0) {
            cells[index - 1].value = '';
            cells[index - 1].focus();
            sync();
            e.preventDefault();
          } else if (e.key === 'ArrowLeft' && index > 0) {
            cells[index - 1].focus();
            e.preventDefault();
          } else if (e.key === 'ArrowRight' && index < length - 1) {
            cells[index + 1].focus();
            e.preventDefault();
          }
        });
        cell.addEventListener('paste', function (e) {
          var text = (e.clipboardData || window.clipboardData).getData('text').replace(/\D/g, '');
          if (!text) return;
          e.preventDefault();
          fill(index === 0 || text.length >= length ? 0 : index, text);
        });
        cell.addEventListener('focus', function () {
          cell.select();
        });
        cells.push(cell);
        box.appendChild(cell);
      })(n);
    }

    // Whatever sets the real input (autofill, a password manager, an automated test) is shown in the cells.
    input.addEventListener('input', function () {
      var digits = input.value.replace(/\D/g, '');
      cells.forEach(function (c, i) {
        c.value = digits.charAt(i);
      });
    });

    input.classList.add('plan-otp-source');
    input.tabIndex = -1;
    host.insertBefore(box, input);
    host.classList.add('is-enhanced');
    if (input.value) fill(0, input.value.replace(/\D/g, ''));
    cells[0].focus();
    if (label) {
      label.addEventListener('click', function (e) {
        e.preventDefault();
        cells[0].focus();
      });
    }
  }

  // The web app's "Forgot password?" sends `login_hint=plan:reset` through a normal authorization request (so the
  // session, state and PKCE cookie survive the reset); this hands the visitor straight on to the reset form.
  // "Back to sign in" on the reset form returns to this same sign-in page, whose hint still says "reset": that one
  // visit is not forwarded again (a per-tab flag set by the back link).
  var SKIP_KEY = 'plan-skip-reset-forward';
  function followResetMarker() {
    var back = document.getElementById('kc-back-to-login');
    if (back) {
      back.addEventListener('click', function () {
        try {
          window.sessionStorage.setItem(SKIP_KEY, '1');
        } catch {
          /* storage unavailable: the visitor may be forwarded to the reset form again */
        }
      });
    }
    var marker = document.querySelector('[data-plan-reset-start]');
    var link = document.getElementById('kc-forgot-password');
    if (!marker || !link || !link.href) return;
    var skip;
    try {
      skip = window.sessionStorage.getItem(SKIP_KEY) === '1';
      window.sessionStorage.removeItem(SKIP_KEY);
    } catch {
      skip = false;
    }
    if (!skip) window.location.replace(link.href);
  }

  onReady(function () {
    followResetMarker();
    bindTheme();
    bindPasswordToggles();
    var hosts = document.querySelectorAll('[data-plan-otp]');
    Array.prototype.forEach.call(hosts, enhanceOtp);
  });
})();
