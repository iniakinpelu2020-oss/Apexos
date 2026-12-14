/* ApexOS shared network layer.
 *
 * One PocketBase client for every suite app: REST, auth, realtime and file
 * URLs. Zero dependencies and no secrets - the server URL is a setting, and
 * the session token belongs to the signed-in user on this device.
 *
 * Server URL precedence: this app's own localStorage key, then the ApexOS
 * shared key written by the Server settings app, then the default.
 */
(function (global) {
  'use strict';

  var SERVER_KEY = 'apex_server_url';
  var SESSION_KEY = 'apex_pb_session';
  var DEFAULT_SERVER = 'http://127.0.0.1:8090';
  var TIMEOUT_MS = 15000;

  function read(key) {
    try { return global.localStorage.getItem(key); } catch (err) { return null; }
  }

  function write(key, value) {
    try {
      if (value === null) global.localStorage.removeItem(key);
      else global.localStorage.setItem(key, value);
    } catch (err) { /* private mode */ }
  }

  function normalizeServer(value) {
    var url = String(value || '').trim();
    if (!url) return '';
    if (!/^https?:\/\//i.test(url)) url = 'http://' + url;
    return url.replace(/\/+$/, '');
  }

  function server() {
    return normalizeServer(read(SERVER_KEY)) || DEFAULT_SERVER;
  }

  function setServer(value) {
    var next = normalizeServer(value);
    write(SERVER_KEY, next || null);
    broadcast({ type: 'server-changed', server: server() });
    return server();
  }

  function url(path) {
    return server() + path;
  }

  /* ---------- session ---------- */

  function session() {
    var raw = read(SESSION_KEY);
    if (!raw) return null;
    try {
      var value = JSON.parse(raw);
      return value && value.token ? value : null;
    } catch (err) {
      return null;
    }
  }

  function token() {
    var current = session();
    return current ? current.token : '';
  }

  function user() {
    var current = session();
    return current ? current.user : null;
  }

  function setSession(next) {
    write(SESSION_KEY, next ? JSON.stringify(next) : null);
    broadcast({ type: 'session-changed', user: next ? next.user : null });
    return next;
  }

  function broadcast(message) {
    try {
      if (!('BroadcastChannel' in global)) return;
      var channel = new BroadcastChannel('apex-server');
      channel.postMessage(message);
      channel.close();
    } catch (err) { /* ignore */ }
  }

  /* ---------- transport ---------- */

  function parse(res) {
    return res.text().then(function (text) {
      var data = null;
      try { data = text ? JSON.parse(text) : null; } catch (err) { /* not JSON */ }
      if (!res.ok) {
        /* A rejected token means this device is signed out for real. Clear it
           so the app can show the sign-in card instead of an empty shell. */
        if (res.status === 401) setSession(null);
        var detail = (data && (data.message || (data.data && data.data.message))) || '';
        var err = new Error(detail || ('Server answered ' + res.status));
        err.status = res.status;
        err.data = data;
        throw err;
      }
      return data;
    });
  }

  function request(path, options) {
    var opts = options || {};
    var headers = { Accept: 'application/json' };
    if (token()) headers.Authorization = token();

    var body = opts.body;
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    if (opts.headers) {
      Object.keys(opts.headers).forEach(function (key) { headers[key] = opts.headers[key]; });
    }

    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller ? global.setTimeout(function () { controller.abort(); }, TIMEOUT_MS) : 0;

    return global.fetch(url(path), {
      method: opts.method || 'GET',
      headers: headers,
      body: body,
      signal: controller ? controller.signal : undefined,
      cache: 'no-store'
    }).then(function (res) {
      if (timer) global.clearTimeout(timer);
      markOnline(true);
      return parse(res);
    }).catch(function (err) {
      if (timer) global.clearTimeout(timer);
      if (err && err.status) throw err;
      markOnline(false);
      var offline = new Error('Cannot reach the Apex server at ' + server());
      offline.offline = true;
      offline.cause = err;
      throw offline;
    });
  }

  /* ---------- collections ---------- */

  function records(collection) {
    return '/api/collections/' + encodeURIComponent(collection) + '/records';
  }

  function query(params) {
    var parts = [];
    Object.keys(params || {}).forEach(function (key) {
      var value = params[key];
      if (value === undefined || value === null || value === '') return;
      parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
    });
    return parts.length ? '?' + parts.join('&') : '';
  }

  function list(collection, params) {
    return request(records(collection) + query(params));
  }

  function get(collection, id) {
    return request(records(collection) + '/' + encodeURIComponent(id));
  }

  function create(collection, data, form) {
    var body = data;
    if (form) {
      body = new FormData();
      Object.keys(data || {}).forEach(function (key) {
        var value = data[key];
        if (value === undefined || value === null) return;
        body.append(key, typeof value === 'object' && !(value instanceof Blob) ? JSON.stringify(value) : value);
      });
      if (form.file) body.append('file', form.file, form.name || 'upload');
    }
    return request(records(collection), { method: 'POST', body: body });
  }

  function update(collection, id, data, form) {
    var body = data;
    if (form && form.file) {
      body = new FormData();
      Object.keys(data || {}).forEach(function (key) {
        var value = data[key];
        if (value === undefined || value === null) return;
        body.append(key, typeof value === 'object' && !(value instanceof Blob) ? JSON.stringify(value) : value);
      });
      body.append('file', form.file, form.name || 'upload');
    }
    return request(records(collection) + '/' + encodeURIComponent(id), { method: 'PATCH', body: body });
  }

  function remove(collection, id) {
    return request(records(collection) + '/' + encodeURIComponent(id), { method: 'DELETE' });
  }

  function quoteValue(value) {
    return '"' + String(value === null || value === undefined ? '' : value)
      .replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }

  /* Outbox replay must not create a row twice when the first answer was lost.
     The row's client_id is the idempotency key. */
  function createOnce(collection, data) {
    var key = data && data.client_id;
    if (!key) return create(collection, data);
    return list(collection, { filter: 'client_id = ' + quoteValue(key), perPage: 1 })
      .then(function (result) {
        if (result && result.items && result.items.length) return result.items[0];
        return create(collection, data);
      });
  }

  /* ---------- auth ---------- */

  function signIn(identity, password) {
    return request('/api/collections/users/auth-with-password', {
      method: 'POST',
      body: { identity: String(identity || '').trim(), password: password }
    }).then(function (data) {
      setSession({ token: data.token, user: data.record });
      touch();
      return data.record;
    });
  }

  function signUp(email, password, extra) {
    var data = { email: String(email || '').trim(), password: password, passwordConfirm: password };
    Object.keys(extra || {}).forEach(function (key) { data[key] = extra[key]; });
    return create('users', data).then(function (record) {
      return signIn(email, password).then(function () { return record; });
    });
  }

  function signOut() {
    setSession(null);
  }

  function refresh() {
    if (!token()) return Promise.resolve(null);
    return request('/api/collections/users/auth-refresh', { method: 'POST' }).then(function (data) {
      setSession({ token: data.token, user: data.record });
      return data.record;
    });
  }

  /* ---------- presence ---------- */

  var lastHeartbeat = 0;

  function touch(force) {
    if (!token()) return Promise.resolve(null);
    var now = Date.now();
    if (!force && now - lastHeartbeat < 25000) return Promise.resolve(null);
    lastHeartbeat = now;
    var current = user();
    if (!current) return Promise.resolve(null);
    return update('users', current.id, { last_seen: new Date().toISOString() }).catch(function () { return null; });
  }

  function isOnlineUser(record) {
    if (!record || !record.last_seen) return false;
    var seen = Date.parse(record.last_seen);
    return isFinite(seen) && Date.now() - seen < 90000;
  }

  /* ---------- realtime (SSE) ---------- */

  var source = null;
  var clientId = '';
  var subscriptions = [];
  var handlers = [];
  var live = false;
  var reconnect = 0;
  var connecting = false;

  /* Topics are collection scoped: "messages" becomes "messages/*". */
  function topicFor(name) {
    var value = String(name || '').trim();
    if (!value) return '';
    if (value === '*' || value.indexOf('/') !== -1) return value;
    return value + '/*';
  }

  function collectionOf(topic) {
    return String(topic || '').split('/')[0];
  }

  function postSubscriptions() {
    if (!source || !clientId) return Promise.resolve(null);
    return request('/api/realtime', {
      method: 'POST',
      body: { clientId: clientId, subscriptions: subscriptions }
    }).catch(function () { return null; });
  }

  /* PocketBase sends each realtime event as a named SSE event whose name is the
     subscription topic, so one listener per topic is required. */
  function bind(topic) {
    if (!source || !topic) return;
    source.addEventListener(topic, function (event) {
      var data = null;
      try { data = JSON.parse(event.data); } catch (err) { return; }
      handlers.forEach(function (handler) {
        try { handler(collectionOf(topic), data); } catch (err) { /* one bad app must not stop the rest */ }
      });
    });
  }

  function openRealtime() {
    if (connecting || source || !subscriptions.length) return;
    if (typeof global.EventSource !== 'function') return;
    connecting = true;
    clientId = '';

    try {
      source = new EventSource(url('/api/realtime'));
    } catch (err) {
      connecting = false;
      source = null;
      return;
    }

    source.addEventListener('PB_CONNECT', function (event) {
      try { clientId = JSON.parse(event.data).clientId || ''; } catch (err) { clientId = ''; }
      live = true;
      reconnect = 0;
      connecting = false;
      if (!clientId) return;
      /* The POST carries the user token, which authorizes this stream. */
      postSubscriptions();
      subscriptions.forEach(bind);
    });

    source.onopen = function () { connecting = false; };

    source.onerror = function () {
      live = false;
      connecting = false;
      clientId = '';
      if (source) {
        try { source.close(); } catch (err) { /* ignore */ }
        source = null;
      }
      if (!subscriptions.length) return;
      reconnect = Math.min(reconnect + 1, 6);
      global.setTimeout(openRealtime, reconnect * 1500);
    };
  }

  function subscribe(topics, handler) {
    var wanted = (Array.isArray(topics) ? topics : [topics]).filter(Boolean);
    handlers.push(handler);
    var added = [];
    wanted.forEach(function (name) {
      var topic = topicFor(name);
      if (topic && subscriptions.indexOf(topic) === -1) {
        subscriptions.push(topic);
        added.push(topic);
      }
    });

    if (!source) {
      openRealtime();
    } else if (live && clientId && added.length) {
      postSubscriptions();
      added.forEach(bind);
    }

    return function off() {
      var index = handlers.indexOf(handler);
      if (index !== -1) handlers.splice(index, 1);
    };
  }

  /* Realtime first, polling as the safety net: LAN servers and some webviews
     drop SSE connections, and the apps must still catch up. */
  function watch(topics, handler, intervalMs) {
    var off = subscribe(topics, function (topic, data) {
      handler(topic, data);
    });
    var timer = global.setInterval(function () {
      if (!live) handler(null, { action: 'poll' });
    }, intervalMs || 8000);
    return function stop() { off(); global.clearInterval(timer); };
  }

  function isLive() { return live; }

  /* ---------- files ---------- */

  function fileUrl(record, filename) {
    if (!record || !filename) return '';
    var collection = record.collectionId || record.collectionName || '';
    var base = url('/api/files/' + encodeURIComponent(collection) + '/' + encodeURIComponent(record.id) + '/' + encodeURIComponent(filename));
    return token() ? base + '?token=' + encodeURIComponent(token()) : base;
  }

  /* ---------- health ---------- */

  var reachable = null;

  function markOnline(ok) {
    if (reachable === ok) return;
    reachable = ok;
    broadcast({ type: 'reachability', reachable: ok });
  }

  function status() {
    return { server: server(), reachable: reachable, live: live };
  }

  function ping() {
    return request('/api/health').then(function (data) {
      return { ok: true, code: data && data.code, message: data && data.message, server: server() };
    }).catch(function (err) {
      return { ok: false, message: err.message, server: server() };
    });
  }

  global.ApexNet = {
    defaultServer: DEFAULT_SERVER,
    server: server,
    setServer: setServer,
    normalizeServer: normalizeServer,
    url: url,
    request: request,
    list: list,
    get: get,
    create: create,
    createOnce: createOnce,
    update: update,
    remove: remove,
    signIn: signIn,
    signUp: signUp,
    signOut: signOut,
    refresh: refresh,
    session: session,
    token: token,
    user: user,
    touch: touch,
    isOnlineUser: isOnlineUser,
    subscribe: subscribe,
    watch: watch,
    isLive: isLive,
    fileUrl: fileUrl,
    status: status,
    ping: ping
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
