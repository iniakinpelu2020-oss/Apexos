/* Apex Chat - direct and group messages on a self-hosted PocketBase server.
 *
 * Online: writes go straight to PocketBase and arrive on other devices through
 * realtime subscriptions. Offline: writes go to the local outbox, the message
 * shows as "sending", and it replays when the server answers again.
 */
(function () {
  'use strict';

  var Net = window.ApexNet;
  var Local = window.ApexLocal;
  var Core = window.ApexCore;

  var me = null;
  var rooms = [];
  var users = {};
  var active = null;
  var messages = [];
  var pendingFile = null;
  var stopWatch = null;
  var lastTypingSent = 0;
  var activeKey = 'apex_chat_active';

  var dom = {};

  function quote(value) {
    return '"' + String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }

  function otherMember(room) {
    var ids = room.members || [];
    for (var i = 0; i < ids.length; i += 1) if (ids[i] !== me.id) return ids[i];
    return me.id;
  }

  function roomTitle(room) {
    if (!room) return '';
    if (room.kind === 'dm') {
      var other = users[otherMember(room)];
      return other ? Core.displayName(other) : room.title || 'Direct message';
    }
    return room.title || 'Group';
  }

  function userOf(id) {
    return users[id] || { id: id, display_name: 'Member' };
  }

  function rememberUser(record) {
    if (!record || !record.id) return;
    users[record.id] = record;
    Local.put('users', record);
  }

  async function loadUsers() {
    try {
      var result = await Net.list('users', { perPage: 200, sort: 'display_name' });
      (result.items || []).forEach(rememberUser);
    } catch (err) {
      var cached = await Local.all('users');
      cached.forEach(function (record) { users[record.id] = record; });
    }
  }

  /* ---------- rooms ---------- */

  async function loadRooms() {
    var server = null;
    try {
      server = (await Net.list('rooms', {
        filter: 'members ~ ' + quote(me.id),
        sort: '-last_at',
        perPage: 100
      })).items || [];
    } catch (err) {
      /* offline: fall back to this device's copy */
    }
    if (server) {
      await Local.putMany('rooms', server);
      rooms = server;
    } else {
      rooms = (await Local.all('rooms')).filter(function (room) {
        return (room.members || []).indexOf(me.id) !== -1;
      });
      rooms.sort(function (a, b) { return String(b.last_at || '').localeCompare(String(a.last_at || '')); });
    }
    renderRooms();
  }

  function renderRooms() {
    dom.roomList.innerHTML = '';
    rooms.forEach(function (room) {
      var title = roomTitle(room);
      var person = room.kind === 'dm' ? userOf(otherMember(room)) : null;
      var button = Core.el('button', {
        class: 'room' + (active === room.id ? ' is-active' : ''),
        type: 'button',
        role: 'listitem',
        onclick: function () { openRoom(room.id); }
      });
      button.appendChild(Core.avatar(person || { display_name: title }, 38));
      var body = Core.el('div', { class: 'room-body' }, [
        Core.el('div', { class: 'room-title', text: title }),
        Core.el('div', {
          class: 'room-last',
          text: room.last_text || (room.kind === 'dm' ? 'No messages yet' : 'Group of ' + (room.members || []).length)
        })
      ]);
      button.appendChild(body);
      if (person) button.appendChild(Core.dot(person));
      if (isTyping(room)) button.appendChild(Core.el('span', { class: 'typing', text: '…' }));
      dom.roomList.appendChild(button);
    });
    dom.roomEmpty.hidden = rooms.length > 0;
  }

  function isTyping(room) {
    var map = room.typing || {};
    return Object.keys(map).some(function (id) {
      return id !== me.id && Date.now() - Number(map[id]) < 5000;
    });
  }

  async function openRoom(id) {
    active = id;
    try { localStorage.setItem(activeKey, id); } catch (err) { /* ignore */ }
    pendingFile = null;
    dom.fileInput.value = '';
    renderRooms();
    renderHeader();
    await loadMessages();
    markRead();
  }

  function renderHeader() {
    var room = rooms.filter(function (item) { return item.id === active; })[0];
    dom.headTitle.textContent = room ? roomTitle(room) : 'Pick a conversation';
    dom.headAvatar.innerHTML = '';
    if (!room) return;
    var person = room.kind === 'dm' ? userOf(otherMember(room)) : { display_name: roomTitle(room) };
    dom.headAvatar.appendChild(Core.avatar(person, 34));
    dom.roomInfo.hidden = false;
    var typing = [];
    var map = room.typing || {};
    Object.keys(map).forEach(function (id) {
      if (id !== me.id && Date.now() - Number(map[id]) < 5000) typing.push(Core.displayName(userOf(id)));
    });
    dom.typing.textContent = typing.length
      ? (typing.length === 1 ? typing[0] + ' is typing…' : typing.slice(0, 2).join(', ') + ' are typing…')
      : '';
  }

  /* ---------- messages ---------- */

  async function loadMessages() {
    if (!active) return;
    var filtered = [];
    try {
      var result = await Net.list('messages', {
        filter: 'room = ' + quote(active),
        sort: 'created',
        perPage: 200,
        expand: 'author'
      });
      filtered = result.items || [];
      await Local.putMany('messages', filtered);
      filtered.forEach(function (message) {
        var author = message.expand && message.expand.author;
        if (author) rememberUser(author);
        if (!users[message.author]) rememberUser({ id: message.author, display_name: 'Member' });
      });
    } catch (err) {
      filtered = (await Local.all('messages')).filter(function (message) {
        return message.room === active;
      }).sort(function (a, b) { return String(a.created || '').localeCompare(String(b.created || '')); });
    }
    var queued = (await Local.outbox()).filter(function (row) {
      return row.collection === 'messages' && row.data.room === active;
    }).map(function (row) {
      return {
        id: row.client_id,
        room: row.data.room,
        author: row.data.author,
        text: row.data.text,
        attachment: row.data.attachment_client,
        pending: true,
        created: row.at
      };
    });
    messages = filtered.concat(queued);
    renderMessages();
    updateQueueNote();
  }

  function linkify(text) {
    var safe = Core.esc(text);
    return safe.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
  }

  function bubbleFor(message) {
    var mine = message.author === me.id;
    var wrap = Core.el('div', { class: 'msg' + (mine ? ' is-mine' : '') + (message.pending ? ' is-pending' : '') });
    var author = userOf(message.author);
    wrap.appendChild(Core.avatar(author, 28));

    var bubble = Core.el('div', { class: 'bubble' });
    if (!mine) bubble.appendChild(Core.el('div', { class: 'who', text: Core.displayName(author) }));

    if (message.text) {
      var text = Core.el('div', { class: 'text' });
      text.innerHTML = linkify(message.text);
      bubble.appendChild(text);
    }

    if (message.attachment) {
      var name = message.attachment;
      var src = message.pending ? '' : Net.fileUrl(message, name);
      var type = String(message.attachment_type || '');
      if (src && /^image\//.test(type || guessType(name))) {
        bubble.appendChild(Core.el('img', { src: src, alt: name, loading: 'lazy' }));
      } else if (src && /^video\//.test(type || guessType(name))) {
        bubble.appendChild(Core.el('video', { src: src, controls: true, preload: 'metadata' }));
      } else if (src) {
        bubble.appendChild(Core.el('a', {
          class: 'file',
          href: src,
          target: '_blank',
          rel: 'noopener',
          download: name,
          text: '📎 ' + name
        }));
      } else {
        bubble.appendChild(Core.el('div', { class: 'file muted small', text: '📎 ' + name + ' (uploads when online)' }));
      }
    }

    var meta = Core.el('div', { class: 'meta' });
    meta.appendChild(Core.el('span', { text: Core.time(message.created) }));
    if (message.pending) meta.appendChild(Core.el('span', { text: '· sending' }));
    else if (mine && readCount(message) > 0) meta.appendChild(Core.el('span', { text: '· read' }));
    bubble.appendChild(meta);

    wrap.appendChild(bubble);
    return wrap;
  }

  /* A realtime event for our own message can arrive before the POST response
     resolves, so the same id must never be added twice. */
  function addMessage(message) {
    var index = messages.map(function (item) { return item.id; }).indexOf(message.id);
    if (index === -1) messages.push(message);
    else messages[index] = Object.assign(messages[index], message);
    messages.sort(function (a, b) { return String(a.created || '').localeCompare(String(b.created || '')); });
    renderMessages();
  }

  function guessType(name) {
    var ext = String(name || '').split('.').pop().toLowerCase();
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif'].indexOf(ext) !== -1) return 'image/' + ext;
    if (['mp4', 'webm', 'mov'].indexOf(ext) !== -1) return 'video/' + ext;
    if (['mp3', 'ogg', 'wav', 'm4a'].indexOf(ext) !== -1) return 'audio/' + ext;
    return 'application/octet-stream';
  }

  function readCount(message) {
    var readers = message.read_by || [];
    return readers.filter(function (id) { return id !== me.id; }).length;
  }

  function renderMessages() {
    var nearBottom = dom.messages.scrollHeight - dom.messages.scrollTop - dom.messages.clientHeight < 120;
    dom.messages.innerHTML = '';
    if (!active) {
      dom.messages.appendChild(Core.el('p', { class: 'muted', text: 'Choose a conversation on the left, or start a new one.' }));
      return;
    }
    if (!messages.length) {
      dom.messages.appendChild(Core.el('p', { class: 'muted', text: 'No messages yet. Say hello.' }));
      return;
    }
    var lastDay = '';
    messages.forEach(function (message) {
      var day = new Date(message.created || Date.now()).toDateString();
      if (day !== lastDay) {
        lastDay = day;
        dom.messages.appendChild(Core.el('div', {
          class: 'muted small',
          style: 'text-align:center;margin:8px 0',
          text: day
        }));
      }
      dom.messages.appendChild(bubbleFor(message));
    });
    if (nearBottom) dom.messages.scrollTop = dom.messages.scrollHeight;
  }

  function updateQueueNote() {
    Local.outbox().then(function (rows) {
      dom.queueNote.hidden = rows.length === 0;
      dom.queueNote.textContent = rows.length + (rows.length === 1 ? ' message waiting to send' : ' messages waiting to send');
    });
  }

  async function send() {
    var text = dom.textInput.value.trim();
    var file = pendingFile;
    if (!text && !file) return;
    if (!active) return Core.toast('Pick a conversation first.', 'bad');

    dom.textInput.value = '';
    dom.textInput.style.height = 'auto';
    pendingFile = null;
    dom.fileInput.value = '';

    var data = {
      room: active,
      author: me.id,
      text: text,
      read_by: [me.id]
    };
    var clientId = Core.uid();
    data.client_id = clientId;

    if (file) data.attachment_client = file.name;

    var optimistic = {
      id: clientId,
      room: active,
      author: me.id,
      text: text,
      attachment: file ? file.name : '',
      attachment_type: file ? file.type : '',
      read_by: [me.id],
      pending: true,
      created: new Date().toISOString()
    };

    if (!file && Net.status().reachable === false) {
      await Local.queue({ collection: 'messages', data: data, client_id: clientId });
      addMessage(optimistic);
      updateQueueNote();
      return;
    }

    try {
      var record;
      if (file) {
        record = await Net.create('messages', data, { file: file, name: file.name });
        optimistic.attachment = record.attachment || file.name;
        optimistic.attachment_type = file.type;
        optimistic.id = record.id;
        delete optimistic.pending;
      } else {
        record = await Net.create('messages', data);
        optimistic.id = record.id;
        delete optimistic.pending;
      }
      addMessage(optimistic);
      await Local.put('messages', record);
      bumpRoom(text || (file ? '📎 ' + file.name : ''));
    } catch (err) {
      if (err.offline) {
        await Local.queue({ collection: 'messages', data: data, client_id: clientId });
      } else {
        Core.toast(err.message || 'Message failed.', 'bad');
      }
      addMessage(optimistic);
      updateQueueNote();
    }
  }

  function bumpRoom(text) {
    var room = rooms.filter(function (item) { return item.id === active; })[0];
    if (!room) return;
    room.last_text = text;
    room.last_at = new Date().toISOString();
    Local.put('rooms', room);
    renderRooms();
    if (Net.status().reachable !== false) {
      Net.update('rooms', room.id, { last_text: text, last_at: room.last_at }).catch(function () { /* retried on next send */ });
    }
  }

  /* ---------- read + typing ---------- */

  async function markRead() {
    if (!active) return;
    var unread = messages.filter(function (message) {
      return !message.pending && message.author !== me.id && (message.read_by || []).indexOf(me.id) === -1;
    }).slice(-40);
    if (!unread.length || Net.status().reachable === false) return;
    await Promise.all(unread.map(function (message) {
      var next = (message.read_by || []).concat([me.id]);
      message.read_by = next;
      return Net.update('messages', message.id, { read_by: next }).catch(function () { /* stay unread */ });
    }));
  }

  var typingSent = Core.debounce(function () {
    if (!active || Net.status().reachable === false) return;
    var room = rooms.filter(function (item) { return item.id === active; })[0];
    if (!room) return;
    var map = Object.assign({}, room.typing || {});
    map[me.id] = Date.now();
    room.typing = map;
    lastTypingSent = Date.now();
    Net.update('rooms', room.id, { typing: map }).catch(function () { /* typing is best effort */ });
  }, 1200);

  /* ---------- new room ---------- */

  function chooseUsers(title, single, done) {
    var body = Core.el('div');
    var search = Core.el('input', { class: 'input', placeholder: 'Search people', type: 'search' });
    var list = Core.el('div', { class: 'stack', style: 'margin-top:10px;max-height:46vh;overflow:auto' });
    body.appendChild(search);
    body.appendChild(list);
    var picked = [];

    function paint() {
      var term = search.value.trim().toLowerCase();
      list.innerHTML = '';
      Object.keys(users).map(function (id) { return users[id]; }).filter(function (user) {
        return user.id !== me.id;
      }).filter(function (user) {
        var label = (Core.displayName(user) + ' ' + (user.handle || '')).toLowerCase();
        return !term || label.indexOf(term) !== -1;
      }).forEach(function (user) {
        var row = Core.el('button', {
          class: 'room' + (picked.indexOf(user.id) !== -1 ? ' is-active' : ''),
          type: 'button'
        });
        row.appendChild(Core.avatar(user, 34));
        row.appendChild(Core.el('div', { class: 'room-body' }, [
          Core.el('div', { class: 'room-title', text: Core.displayName(user) }),
          Core.el('div', { class: 'room-last', text: user.handle ? '@' + user.handle : (user.email || '') })
        ]));
        row.appendChild(Core.dot(user));
        row.addEventListener('click', function () {
          if (single) {
            close();
            done([user.id]);
            return;
          }
          var index = picked.indexOf(user.id);
          if (index === -1) picked.push(user.id); else picked.splice(index, 1);
          paint();
        });
        list.appendChild(row);
      });
    }

    search.addEventListener('input', paint);
    paint();
    var close = Core.modal(title, body, single ? [] : [{
      label: 'Create group',
      primary: true,
      onClick: function (shut) {
        if (!picked.length) return Core.toast('Pick at least one person.', 'bad');
        shut();
        done(picked);
      }
    }]);
  }

  async function startDirect(otherId) {
    var existing = rooms.filter(function (room) {
      return room.kind === 'dm' && (room.members || []).indexOf(otherId) !== -1;
    })[0];
    if (existing) return openRoom(existing.id);
    try {
      var room = await Net.create('rooms', {
        title: Core.displayName(userOf(otherId)),
        kind: 'dm',
        members: [me.id, otherId],
        created_by: me.id,
        typing: {}
      });
      rooms.unshift(room);
      await Local.put('rooms', room);
      renderRooms();
      openRoom(room.id);
    } catch (err) {
      Core.toast(err.offline ? 'Server offline: start the conversation when it is back.' : err.message, 'bad');
    }
  }

  async function startGroup(memberIds) {
    var name = window.prompt('Group name', 'Apex group');
    if (!name) return;
    try {
      var room = await Net.create('rooms', {
        title: name,
        kind: 'group',
        members: [me.id].concat(memberIds),
        created_by: me.id,
        typing: {}
      });
      rooms.unshift(room);
      await Local.put('rooms', room);
      renderRooms();
      openRoom(room.id);
    } catch (err) {
      Core.toast(err.message || 'Could not create the group.', 'bad');
    }
  }

  /* ---------- search ---------- */

  async function search() {
    var term = dom.searchInput.value.trim();
    if (!term) return;
    var body = Core.el('div');
    var list = Core.el('div', { class: 'stack' });
    body.appendChild(list);
    Core.modal('Search: ' + term, body);

    var results = [];
    try {
      var response = await Net.list('messages', {
        filter: 'text ~ ' + quote(term),
        sort: '-created',
        perPage: 50,
        expand: 'room'
      });
      results = response.items || [];
    } catch (err) {
      var all = await Local.all('messages');
      var needle = term.toLowerCase();
      results = all.filter(function (message) {
        return String(message.text || '').toLowerCase().indexOf(needle) !== -1;
      }).slice(-50).reverse();
    }

    if (!results.length) {
      list.appendChild(Core.el('p', { class: 'muted', text: 'No message matches that.' }));
      return;
    }

    results.forEach(function (message) {
      var room = message.expand && message.expand.room;
      var title = room ? room.title : (rooms.filter(function (item) { return item.id === message.room; })[0] || {}).title;
      var row = Core.el('button', { class: 'room', type: 'button' }, [
        Core.el('div', { class: 'room-body' }, [
          Core.el('div', { class: 'room-title', text: Core.displayName(userOf(message.author)) }),
          Core.el('div', { class: 'room-last', text: (title ? title + ' · ' : '') + (message.text || '') })
        ]),
        Core.el('span', { class: 'muted small', text: Core.rel(message.created) })
      ]);
      row.addEventListener('click', function () {
        Core.$$('.modal').forEach(function (node) { node.remove(); });
        openRoom(message.room);
      });
      list.appendChild(row);
    });
  }

  /* ---------- realtime ---------- */

  function onRealtime(topic, data) {
    if (data && data.action === 'poll') {
      loadRooms();
      if (active) loadMessages();
      return;
    }
    var record = data && data.record;
    if (!record) return;

    if (topic === 'messages' || (record.room && data.action)) {
      if (record.room === active) {
        var index = messages.map(function (item) { return item.id; }).indexOf(record.id);
        if (data.action === 'delete') {
          messages = messages.filter(function (item) { return item.id !== record.id; });
        } else if (index === -1) {
          messages.push(record);
          messages.sort(function (a, b) { return String(a.created || '').localeCompare(String(b.created || '')); });
          if (record.author !== me.id) markRead();
        } else {
          messages[index] = record;
        }
        renderMessages();
      }
    }

    if (topic === 'rooms' && data.action === 'update') {
      var room = rooms.filter(function (item) { return item.id === record.id; })[0];
      if (room) Object.assign(room, record);
      Local.put('rooms', record);
      renderRooms();
      if (record.id === active) renderHeader();
    }
  }

  /* ---------- boot ---------- */

  async function flushOutbox() {
    var result = await Local.flush(function (row) {
      return Net.createOnce(row.collection, row.data);
    });
    if (result.sent) {
      Core.toast(result.sent + ' queued message delivered.');
      if (active) await loadMessages();
    }
    updateQueueNote();
  }

  function bind() {
    dom.composer.addEventListener('submit', function (event) {
      event.preventDefault();
      send();
    });
    dom.textInput.addEventListener('input', function () {
      dom.textInput.style.height = 'auto';
      dom.textInput.style.height = Math.min(140, dom.textInput.scrollHeight) + 'px';
      typingSent();
    });
    dom.textInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        send();
      }
    });
    dom.fileInput.addEventListener('change', function () {
      pendingFile = dom.fileInput.files[0] || null;
      if (pendingFile) Core.toast('Attached ' + pendingFile.name + ' (' + Core.bytes(pendingFile.size) + ')');
    });
    dom.newRoom.addEventListener('click', function () {
      Core.modal('New conversation', Core.el('div', { class: 'stack' }, [
        Core.el('button', {
          class: 'btn btn-primary',
          type: 'button',
          text: 'Direct message',
          onclick: function () {
            Core.$$('.modal').forEach(function (node) { node.remove(); });
            chooseUsers('Message someone', true, startDirect);
          }
        }),
        Core.el('button', {
          class: 'btn',
          type: 'button',
          text: 'Group room',
          onclick: function () {
            Core.$$('.modal').forEach(function (node) { node.remove(); });
            chooseUsers('Add people to the group', false, startGroup);
          }
        })
      ]));
    });
    dom.searchInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') search();
    });
    dom.roomInfo.addEventListener('click', function () {
      var room = rooms.filter(function (item) { return item.id === active; })[0];
      if (!room) return;
      var list = Core.el('div', { class: 'stack' });
      (room.members || []).forEach(function (id) {
        var user = userOf(id);
        list.appendChild(Core.el('div', { class: 'row' }, [
          Core.avatar(user, 32),
          Core.el('div', { class: 'grow' }, [
            Core.el('div', { text: Core.displayName(user) }),
            Core.el('div', { class: 'muted small', text: user.handle ? '@' + user.handle : (id === me.id ? 'you' : '') })
          ]),
          Core.dot(user)
        ]));
      });
      Core.modal(roomTitle(room), list);
    });

    document.addEventListener('apex-outbox-rejected', function (event) {
      Core.toast('A queued message was rejected: ' + (event.detail.error.message || 'server rule'), 'bad');
    });

    window.addEventListener('online', flushOutbox);
    window.addEventListener('offline', function () { Core.toast('Offline: messages are saved on this device.'); });
    window.addEventListener('apex-server-built', function () { /* no-op */ });
  }

  async function init() {
    dom.roomList = document.getElementById('roomList');
    dom.roomEmpty = document.getElementById('roomEmpty');
    dom.messages = document.getElementById('messages');
    dom.headTitle = document.getElementById('headTitle');
    dom.headAvatar = document.getElementById('headAvatar');
    dom.typing = document.getElementById('typing');
    dom.composer = document.getElementById('composer');
    dom.textInput = document.getElementById('textInput');
    dom.fileInput = document.getElementById('fileInput');
    dom.sendBtn = document.getElementById('sendBtn');
    dom.newRoom = document.getElementById('newRoom');
    dom.searchInput = document.getElementById('searchInput');
    dom.roomInfo = document.getElementById('roomInfo');
    dom.queueNote = document.getElementById('queueNote');

    me = await Core.boot({ title: 'Apex Chat', subtitle: 'Direct and group messages on your server' });
    bind();
    await loadUsers();
    await loadRooms();
    await flushOutbox();

    var cached = localStorage.getItem(activeKey);
    if (cached && rooms.some(function (room) { return room.id === cached; })) {
      openRoom(cached);
    } else if (rooms.length) {
      openRoom(rooms[0].id);
    } else {
      renderMessages();
    }

    stopWatch = Net.watch(['messages', 'rooms'], onRealtime, 9000);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible') return;
      Net.touch();
      loadRooms();
      if (active) loadMessages().then(markRead);
    });
  }

  init().catch(function (err) {
    console.error(err);
    Core.toast('Chat could not start: ' + err.message, 'bad');
  });
})();
