/* ApexOS shared app chrome, helpers and sign-in gate.
 *
 * Every suite app loads this file and calls ApexCore.boot(). The call resolves
 * with the signed-in user once the PocketBase session exists, and shows the
 * shared sign-in card when it does not.
 */
(function (global) {
  'use strict';

  var Core = {};
  var Net = function () { return global.ApexNet; };

  /* ---------- tiny DOM helpers ---------- */

  Core.$ = function (selector, root) { return (root || document).querySelector(selector); };
  Core.$$ = function (selector, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(selector));
  };

  Core.el = function (tag, props, children) {
    var node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (key) {
      var value = props[key];
      if (value === undefined || value === null) return;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'html') node.innerHTML = value;
      else if (key === 'dataset') Object.keys(value).forEach(function (name) { node.dataset[name] = value[name]; });
      else if (key.indexOf('on') === 0) node.addEventListener(key.slice(2).toLowerCase(), value);
      else if (key in node && key !== 'list') node[key] = value;
      else node.setAttribute(key, value);
    });
    (Array.isArray(children) ? children : children ? [children] : []).forEach(function (child) {
      if (child === null || child === undefined) return;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    });
    return node;
  };

  Core.esc = function (value) {
    return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, function (char) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
    });
  };

  Core.initials = function (name) {
    var words = String(name || '?').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return '?';
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  };

  Core.displayName = function (record) {
    if (!record) return 'Unknown';
    return record.display_name || record.handle || record.email || record.name || 'Unknown';
  };

  Core.bytes = function (size) {
    var value = Number(size) || 0;
    if (value < 1024) return value + ' B';
    if (value < 1048576) return (value / 1024).toFixed(1) + ' KB';
    if (value < 1073741824) return (value / 1048576).toFixed(1) + ' MB';
    return (value / 1073741824).toFixed(2) + ' GB';
  };

  /* Credits are integers in hundredths, so no float ever touches a balance. */
  Core.money = function (hundredths) {
    var value = Number(hundredths) || 0;
    var sign = value < 0 ? '-' : '';
    value = Math.abs(value);
    return sign + Math.floor(value / 100) + '.' + String(value % 100).padStart(2, '0');
  };

  Core.credits = function (text) {
    var value = String(text || '').trim().replace(',', '.');
    var number = Number(value);
    if (!isFinite(number) || number <= 0) return 0;
    return Math.round(number * 100);
  };

  Core.rel = function (iso) {
    var time = Date.parse(iso);
    if (!isFinite(time)) return '';
    var diff = Date.now() - time;
    if (diff < 45000) return 'now';
    var minute = 60000, hour = 3600000, day = 86400000;
    if (diff < hour) return Math.round(diff / minute) + 'm';
    if (diff < day) return Math.round(diff / hour) + 'h';
    if (diff < day * 7) return Math.round(diff / day) + 'd';
    return new Date(time).toLocaleDateString();
  };

  Core.time = function (iso) {
    var time = Date.parse(iso);
    if (!isFinite(time)) return '';
    return new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  Core.debounce = function (fn, wait) {
    var timer = 0;
    return function () {
      var args = arguments, self = this;
      global.clearTimeout(timer);
      timer = global.setTimeout(function () { fn.apply(self, args); }, wait || 250);
    };
  };

  Core.uid = function () { return global.ApexLocal.uid(); };

  Core.online = function () {
    return global.navigator.onLine !== false && Net() && Net().status().reachable !== false;
  };

  /* ---------- toast ---------- */

  var toastNode = null;
  var toastTimer = 0;

  Core.toast = function (message, kind) {
    if (!toastNode) {
      toastNode = Core.el('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
      document.body.appendChild(toastNode);
    }
    toastNode.textContent = message;
    toastNode.className = 'toast is-shown' + (kind ? ' ' + kind : '');
    global.clearTimeout(toastTimer);
    toastTimer = global.setTimeout(function () { toastNode.className = 'toast'; }, 3200);
  };

  /* ---------- modal ---------- */

  Core.modal = function (title, content, actions) {
    var host = Core.el('div', { class: 'modal' });
    var card = Core.el('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true' });
    var bar = Core.el('div', { class: 'modal-bar' }, [
      Core.el('h2', { text: title }),
      Core.el('button', { class: 'modal-x', type: 'button', text: '✕', 'aria-label': 'Close', onclick: close })
    ]);
    card.appendChild(bar);
    card.appendChild(typeof content === 'string' ? Core.el('div', { class: 'modal-body', html: content }) : content);
    if (actions && actions.length) {
      var foot = Core.el('div', { class: 'modal-foot' });
      actions.forEach(function (action) {
        foot.appendChild(Core.el('button', {
          class: 'btn' + (action.primary ? ' btn-primary' : ''),
          type: 'button',
          text: action.label,
          onclick: function () { action.onClick(close); }
        }));
      });
      card.appendChild(foot);
    }
    host.appendChild(card);
    host.addEventListener('click', function (event) { if (event.target === host) close(); });
    document.body.appendChild(host);

    function close() { if (host.parentNode) host.parentNode.removeChild(host); }
    document.addEventListener('keydown', function escape(event) {
      if (event.key !== 'Escape') return;
      document.removeEventListener('keydown', escape);
      close();
    });
    return close;
  };

  /* ---------- avatar ---------- */

  Core.avatar = function (record, size) {
    var name = Core.displayName(record);
    var hue = 0;
    String(name).split('').forEach(function (char) { hue = (hue * 31 + char.charCodeAt(0)) % 360; });
    var avatarName = record && record.avatar;
    if (avatarName && Net()) {
      return Core.el('span', { class: 'avatar', style: 'width:' + (size || 36) + 'px;height:' + (size || 36) + 'px' }, [
        Core.el('img', { src: Net().fileUrl(record, avatarName), alt: name })
      ]);
    }
    var node = Core.el('span', {
      class: 'avatar',
      style: '--hue:' + hue + ';width:' + (size || 36) + 'px;height:' + (size || 36) + 'px;font-size:' + Math.round((size || 36) / 2.6) + 'px',
      text: Core.initials(name),
      title: name
    });
    return node;
  };

  Core.dot = function (record) {
    var online = Net().isOnlineUser(record);
    return Core.el('span', { class: 'dot' + (online ? ' is-on' : ''), title: online ? 'Online' : 'Offline' });
  };

  /* ---------- service worker ---------- */

  Core.registerWorker = function () {
    if (!('serviceWorker' in global.navigator)) return;
    global.navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () {
      /* apps still work online when the worker cannot register */
    });
  };

  /* ---------- session gate ---------- */

  var startResolve = null;
  var waiting = false;

  function signInCard(reason) {
    var body = Core.el('div', { class: 'gate-card' });
    body.innerHTML = [
      '<div class="gate-brand"><span class="gate-mark">A</span><span class="gate-word">Apex<b>OS</b></span></div>',
      '<h1>Sign in</h1>',
      '<p class="gate-sub">One account for chat, feed, wallet and files on your own server.</p>',
      reason ? '<p class="gate-bad">' + Core.esc(reason) + '</p>' : '',
      '<form class="gate-form" novalidate>',
      '<label class="field"><span>Email</span><input class="input" name="email" type="email" autocomplete="username" required></label>',
      '<label class="field"><span>Password</span><input class="input" name="password" type="password" autocomplete="current-password" required></label>',
      '<button class="btn btn-primary" type="submit" data-act="in">Sign in</button>',
      '<div class="gate-extra" hidden>',
      '<label class="field"><span>Name</span><input class="input" name="display_name" autocomplete="name"></label>',
      '<label class="field"><span>Handle</span><input class="input" name="handle" autocomplete="nickname" placeholder="without @"></label>',
      '</div>',
      '<div class="gate-row">',
      '<button class="btn" type="button" data-act="up">Create account</button>',
      '<button class="btn" type="button" data-act="server">Server</button>',
      '</div>',
      '<p class="gate-msg" role="status"></p>',
      '<p class="gate-note">Your sign-in is kept on this device and sent only to your own server. Every app opened inside ApexOS shares this site\'s storage, so the other apps can read this session.</p>',
      '<p class="gate-foot" data-server></p>',
      '</form>'
    ].join('');

    var form = body.querySelector('form');
    var msg = body.querySelector('.gate-msg');
    var extra = body.querySelector('.gate-extra');
    var signup = false;
    var buttons = Core.$$('button', body);

    body.querySelector('[data-server]').textContent = Net().server();

    function busy(on) {
      buttons.forEach(function (button) { button.disabled = on; });
    }

    function say(text, bad) {
      msg.textContent = text || '';
      msg.className = 'gate-msg' + (bad ? ' bad' : '');
    }

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var email = form.email.value.trim();
      var password = form.password.value;
      if (!email) return say('Enter your email address.', true);
      if (!password) return say('Enter a password.', true);
      busy(true);
      say(signup ? 'Creating the account…' : 'Signing in…');
      var call = signup
        ? Net().signUp(email, password, { display_name: form.display_name.value.trim() || email.split('@')[0], handle: form.handle.value.trim() })
        : Net().signIn(email, password);
      call.then(function () {
        if (host.parentNode) host.parentNode.removeChild(host);
        waiting = false;
        if (startResolve) startResolve(Net().user());
      }).catch(function (err) {
        busy(false);
        say(err.message || 'Could not sign in.', true);
        body.querySelector('.gate-foot').textContent = 'Server: ' + Net().server();
      });
    });

    body.querySelector('[data-act="up"]').addEventListener('click', function () {
      signup = !signup;
      extra.hidden = !signup;
      say(signup ? 'Enter a name and handle for the new account.' : '');
    });

    body.querySelector('[data-act="server"]').addEventListener('click', function () {
      var current = global.prompt('Apex server URL (for example http://192.168.1.20:8090)', Net().server());
      if (!current) return;
      Net().setServer(current);
      body.querySelector('.gate-foot').textContent = 'Server: ' + Net().server();
      say('Server set to ' + Net().server() + '. Try again.');
    });

    var host = Core.el('div', { class: 'gate' }, [Core.el('div', { class: 'gate-bg' }), body]);
    document.body.appendChild(host);
    form.email.focus();
    return host;
  }

  /* ---------- top bar ---------- */

  function buildBar(options) {
    var old = Core.$('.app-bar');
    if (old) old.parentNode.removeChild(old);

    var bar = Core.el('header', { class: 'app-bar' });
    var back = Core.el('a', { class: 'bar-back', href: '/index.html', title: 'Back to ApexOS', 'aria-label': 'Back to ApexOS', text: '◀' });
    var titles = Core.el('div', { class: 'bar-titles' }, [
      Core.el('h1', { text: options.title }),
      Core.el('p', { text: options.subtitle || '' })
    ]);
    var pill = Core.el('span', { class: 'pill', id: 'netPill', text: 'Online' });
    var profile = Core.el('button', { class: 'profile', type: 'button', title: 'Account', 'aria-label': 'Account' });
    var right = Core.el('div', { class: 'bar-right' }, [pill, profile]);
    bar.appendChild(back);
    bar.appendChild(titles);
    bar.appendChild(right);
    document.body.insertBefore(bar, document.body.firstChild);

    profile.addEventListener('click', function () {
      var user = Net().user() || {};
      var wrap = Core.el('div');
      wrap.innerHTML = [
        '<p class="muted">Signed in as <b>' + Core.esc(Core.displayName(user)) + '</b></p>',
        '<p class="muted small">' + Core.esc(Net().server()) + '</p>',
        '<div class="modal-row"><a class="btn" href="/apps/server/">Server settings</a>',
        '<button class="btn" type="button" data-out>Sign out</button></div>'
      ].join('');
      wrap.querySelector('[data-out]').addEventListener('click', function () {
        Net().signOut();
        global.location.reload();
      });
      Core.modal('Account', wrap);
    });

    function paint() {
      var user = Net().user();
      profile.innerHTML = '';
      profile.appendChild(Core.avatar(user, 30));
      var online = global.navigator.onLine !== false;
      var reachable = Net().status().reachable;
      pill.className = 'pill' + (online && reachable !== false ? ' is-on' : ' is-off');
      pill.textContent = !online ? 'Device offline' : reachable === false ? 'Server offline' : 'Online';
      pill.title = Net().server();
    }

    global.addEventListener('online', paint);
    global.addEventListener('offline', paint);
    global.setInterval(paint, 6000);
    paint();
    return { paint: paint };
  }

  /* ---------- boot ---------- */

  /* A stored token can belong to a deleted account or a rebuilt server. Ask the
     server; only a real rejection signs the device out. An offline device keeps
     its local session.
   */
  function sessionIsValid() {
    if (!Net().token()) return Promise.resolve(false);
    return Net().refresh().then(function () { return true; }).catch(function (err) {
      if (err && (err.status === 401 || err.status === 404)) {
        Net().signOut();
        return false;
      }
      return true;
    });
  }

  Core.boot = function (options) {
    var opts = options || {};
    Core.registerWorker();

    var tick = function () { if (Net().token()) Net().touch(); };
    try { tick(); } catch (err) { /* session not readable yet */ }
    global.setInterval(tick, 45000);

    document.documentElement.style.visibility = 'hidden';

    return sessionIsValid().then(function (valid) {
      document.documentElement.style.visibility = '';

      if (valid) {
        buildBar(opts);
        return Net().user();
      }

      waiting = true;
      signInCard('');
      return new Promise(function (resolve) {
        startResolve = resolve;
        var timer = global.setInterval(function () {
          if (!waiting && Net().token()) {
            global.clearInterval(timer);
            buildBar(opts);
            resolve(Net().user());
          }
        }, 300);
      });
    });
  };

  global.ApexCore = Core;
})(typeof globalThis !== 'undefined' ? globalThis : window);
