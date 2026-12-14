/* Apex Server Settings - the one place the suite server URL is chosen.
 *
 * This page deliberately does not require a session: it is the door you use
 * when the current server address is wrong. It writes the shared
 * `apex_server_url` key and tells every open app to re-read it.
 */
(function () {
  'use strict';

  var Net = window.ApexNet;
  var Local = window.ApexLocal;
  var Core = window.ApexCore;

  var dom = {};
  var PORT = '8090';

  function privateHost() {
    var host = location.hostname;
    if (!host || host === 'localhost' || host === '127.0.0.1') return '';
    if (/^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return host;
    return '';
  }

  function lanUrl() {
    var host = privateHost();
    if (host) return 'http://' + host + ':' + PORT;
    return 'http://192.168.1.20:' + PORT;
  }

  function paintBar() {
    var bar = Core.el('header', { class: 'app-bar' }, [
      Core.el('a', { class: 'bar-back', href: '/index.html', text: '◀', title: 'Back to ApexOS', 'aria-label': 'Back to ApexOS' }),
      Core.el('div', { class: 'bar-titles' }, [
        Core.el('h1', { text: 'Server settings' }),
        Core.el('p', { text: 'Choose where this suite keeps your data' })
      ]),
      Core.el('div', { class: 'bar-right' }, [
        Core.el('span', { class: 'pill', id: 'netPill', text: 'Checking…' })
      ])
    ]);
    document.body.insertBefore(bar, document.body.firstChild);
    dom.pill = document.getElementById('netPill');
  }

  function setPreset(name) {
    var value = dom.serverUrl.value.trim();
    if (name === 'local') dom.serverUrl.value = 'http://127.0.0.1:' + PORT;
    else if (name === 'lan') dom.serverUrl.value = lanUrl();
    else if (name === 'remote') dom.serverUrl.value = value && !/127\.0\.0\.1|localhost/.test(value) ? value : 'https://';
    dom.serverUrl.focus();
    dom.serverUrl.setSelectionRange(dom.serverUrl.value.length, dom.serverUrl.value.length);
  }

  async function test(announce) {
    dom.result.textContent = 'Testing ' + dom.serverUrl.value + '…';
    var ping = await Net.ping();
    if (ping.ok) {
      dom.result.textContent = 'Connected to ' + ping.server + (ping.message ? ' (' + ping.message + ')' : '') + '.';
      dom.pill.className = 'pill is-on';
      dom.pill.textContent = 'Server online';
      if (announce) Core.toast('Server reachable.');
    } else {
      dom.result.textContent = 'No answer from ' + ping.server + ': ' + (ping.message || 'check the address and that PocketBase is running') + '.';
      dom.pill.className = 'pill is-off';
      dom.pill.textContent = 'Unreachable';
      if (announce) Core.toast('Server did not answer.', 'bad');
    }
    return ping;
  }

  function paintSession() {
    var user = Net.user();
    dom.whoRow.innerHTML = '';
    if (user) {
      dom.whoRow.appendChild(Core.avatar(user, 38));
      dom.whoRow.appendChild(Core.el('div', null, [
        Core.el('div', { text: Core.displayName(user) }),
        Core.el('div', { class: 'muted small', text: user.email || '' })
      ]));
    } else {
      dom.whoRow.appendChild(Core.el('p', { class: 'muted', text: 'Not signed in on this device. Open Chat, Feed or Ledger to sign in.' }));
    }
  }

  async function clearCache() {
    if (!window.confirm('Clear the offline copy of messages, posts, ledger and files on this device?')) return;
    var stores = ['rooms', 'messages', 'posts', 'comments', 'transactions', 'files', 'users', 'outbox'];
    for (var i = 0; i < stores.length; i += 1) await Local.clear(stores[i]);
    dom.cacheNote.textContent = 'Offline cache cleared. The server keeps everything.';
  }

  function init() {
    dom.serverUrl = document.getElementById('serverUrl');
    dom.result = document.getElementById('result');
    dom.whoRow = document.getElementById('whoRow');
    dom.cacheNote = document.getElementById('cacheNote');

    paintBar();
    paintSession();

    dom.serverUrl.value = Net.server();
    document.getElementById('lanHint').textContent = lanUrl() + ' - phones and laptops on the same Wi-Fi or hotspot';

    if (/127\.0\.0\.1|localhost/.test(Net.server())) document.getElementById('presetLocal').checked = true;
    else if (privateHost() && Net.server().indexOf(privateHost()) !== -1) document.getElementById('presetLan').checked = true;
    else document.getElementById('presetRemote').checked = true;

    Core.$$('input[name="preset"]').forEach(function (radio) {
      radio.addEventListener('change', function () { setPreset(radio.value); });
    });

    document.getElementById('testBtn').addEventListener('click', function () {
      Net.setServer(dom.serverUrl.value);
      test(true);
    });

    document.getElementById('saveBtn').addEventListener('click', async function () {
      var saved = Net.setServer(dom.serverUrl.value);
      dom.serverUrl.value = saved;
      var ping = await test(false);
      if (ping.ok) {
        Core.toast('Saved. Every Apex app will use ' + saved);
        document.getElementById('reloadLink').textContent = 'Reload ApexOS';
      } else {
        Core.toast('Saved, but the server did not answer.', 'bad');
      }
    });

    document.getElementById('signOut').addEventListener('click', function () {
      Net.signOut();
      paintSession();
      Core.toast('Signed out on this device.');
    });

    document.getElementById('clearCache').addEventListener('click', clearCache);

    document.getElementById('copyCmd').addEventListener('click', async function () {
      var text = document.getElementById('cmd').textContent;
      try {
        await navigator.clipboard.writeText(text);
        Core.toast('Command copied.');
      } catch (err) {
        Core.toast('Copy failed. Select the text by hand.', 'bad');
      }
    });

    dom.serverUrl.addEventListener('change', function () { test(false); });
    test(false);
  }

  try {
    init();
  } catch (err) {
    console.error(err);
  }
})();
