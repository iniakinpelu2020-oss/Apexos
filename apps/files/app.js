/* Apex Files - file manager on top of PocketBase storage.
 *
 * Uploads go to the `files` collection as a real file field, so PocketBase owns
 * the bytes on disk. The list is cached in IndexedDB: without a server you can
 * still see what is there and copy the names.
 */
(function () {
  'use strict';

  var Net = window.ApexNet;
  var Local = window.ApexLocal;
  var Core = window.ApexCore;

  var me = null;
  var files = [];
  var users = {};
  var dom = {};

  function quote(value) {
    return '"' + String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }

  async function loadUsers() {
    try {
      var result = await Net.list('users', { perPage: 200, sort: 'display_name' });
      (result.items || []).forEach(function (user) {
        users[user.id] = user;
        Local.put('users', user);
      });
    } catch (err) {
      (await Local.all('users')).forEach(function (user) { users[user.id] = user; });
    }
  }

  function ownerName(id) {
    if (id === me.id) return 'You';
    return users[id] ? Core.displayName(users[id]) : 'Member';
  }

  function iconFor(file) {
    var type = String(file.mime || '');
    var name = String(file.name || file.file || '');
    if (/^image\//.test(type) || /\.(png|jpe?g|gif|webp|avif)$/i.test(name)) return '🖼';
    if (/^video\//.test(type) || /\.(mp4|webm|mov)$/i.test(name)) return '🎬';
    if (/^audio\//.test(type) || /\.(mp3|ogg|wav|m4a)$/i.test(name)) return '🎵';
    if (/\.(zip|tar|gz|7z)$/i.test(name)) return '🗜';
    if (/\.(pdf)$/i.test(name)) return '📕';
    return '📄';
  }

  async function load() {
    var server = null;
    try {
      server = (await Net.list('files', { sort: '-created', perPage: 200, expand: 'owner' })).items || [];
    } catch (err) { /* offline */ }

    if (server) {
      await Local.putMany('files', server);
      server.forEach(function (file) {
        if (file.expand && file.expand.owner) {
          users[file.owner] = file.expand.owner;
          Local.put('users', file.expand.owner);
        }
      });
      files = server;
    } else {
      files = (await Local.all('files')).sort(function (a, b) {
        return String(b.created || '').localeCompare(String(a.created || ''));
      });
    }
    paint();
  }

  function paint() {
    var term = dom.searchInput.value.trim().toLowerCase();
    var scope = dom.scope.value;
    var list = files.filter(function (file) {
      if (scope === 'mine' && file.owner !== me.id) return false;
      if (scope === 'all' && file.owner !== me.id && !file.shared) return false;
      if (!term) return true;
      return (String(file.name || '') + ' ' + String(file.folder || '')).toLowerCase().indexOf(term) !== -1;
    });

    dom.fileList.innerHTML = '';
    dom.filesEmpty.hidden = list.length > 0;

    list.forEach(function (file) {
      var url = Net.fileUrl(file, file.file);
      var actions = Core.el('div', { class: 'row' });
      if (url) {
        actions.appendChild(Core.el('a', {
          class: 'btn btn-quiet', href: url, target: '_blank', rel: 'noopener', text: 'Open'
        }));
        actions.appendChild(Core.el('a', {
          class: 'btn btn-quiet', href: url, download: file.name || file.file, text: 'Save'
        }));
      }
      if (file.owner === me.id) {
        actions.appendChild(Core.el('button', {
          class: 'btn btn-danger', type: 'button', text: 'Delete',
          onclick: function () { removeFile(file); }
        }));
      }

      dom.fileList.appendChild(Core.el('div', { class: 'file-row' }, [
        Core.el('div', { class: 'file-icon', text: iconFor(file) }),
        Core.el('div', { class: 'grow' }, [
          Core.el('div', { class: 'file-name', text: file.name || file.file || 'File' }),
          Core.el('div', {
            class: 'muted small',
            text: [file.folder || 'general', Core.bytes(file.size), ownerName(file.owner), Core.rel(file.created)].join(' · ')
          })
        ]),
        actions
      ]));
    });

    var total = files.reduce(function (sum, file) { return sum + (Number(file.size) || 0); }, 0);
    dom.storageNote.textContent = files.length + (files.length === 1 ? ' file' : ' files') + ' · ' + Core.bytes(total) + ' listed';
  }

  async function upload(event) {
    event.preventDefault();
    var input = dom.fileInput;
    var file = input.files[0];
    if (!file) return Core.toast('Choose a file first.', 'bad');
    var data = {
      owner: me.id,
      name: file.name,
      folder: dom.folder.value.trim() || 'general',
      size: file.size,
      mime: file.type || 'application/octet-stream',
      shared: dom.shared.checked
    };

    dom.uploadBtn.disabled = true;
    dom.uploadNote.textContent = 'Uploading ' + Core.bytes(file.size) + '…';
    try {
      var record = await Net.create('files', data, { file: file, name: file.name });
      files.unshift(record);
      await Local.put('files', record);
      input.value = '';
      dom.uploadNote.textContent = '';
      paint();
      Core.toast('Uploaded ' + record.name);
    } catch (err) {
      dom.uploadNote.textContent = '';
      Core.toast(err.offline ? 'The server is offline: uploads need it.' : err.message, 'bad');
    } finally {
      dom.uploadBtn.disabled = false;
    }
  }

  async function removeFile(file) {
    if (!window.confirm('Delete ' + (file.name || file.file) + ' from the server?')) return;
    try {
      await Net.remove('files', file.id);
      files = files.filter(function (item) { return item.id !== file.id; });
      await Local.remove('files', file.id);
      paint();
      Core.toast('File deleted.');
    } catch (err) {
      Core.toast(err.message, 'bad');
    }
  }

  async function init() {
    dom.fileList = document.getElementById('fileList');
    dom.filesEmpty = document.getElementById('filesEmpty');
    dom.searchInput = document.getElementById('searchInput');
    dom.scope = document.getElementById('scope');
    dom.folder = document.getElementById('folder');
    dom.fileInput = document.getElementById('fileInput');
    dom.shared = document.getElementById('shared');
    dom.uploadBtn = document.getElementById('uploadBtn');
    dom.uploadNote = document.getElementById('uploadNote');
    dom.storageNote = document.getElementById('storageNote');

    me = await Core.boot({ title: 'Apex Files', subtitle: 'Local file manager on your server' });
    await loadUsers();
    await load();

    document.getElementById('uploadForm').addEventListener('submit', upload);
    dom.searchInput.addEventListener('input', Core.debounce(paint, 180));
    dom.scope.addEventListener('change', paint);

    var zone = document.getElementById('dropZone');
    ['dragover', 'dragleave', 'drop'].forEach(function (type) {
      zone.addEventListener(type, function (event) {
        event.preventDefault();
        if (type === 'drop' && event.dataTransfer && event.dataTransfer.files.length) {
          dom.fileInput.files = event.dataTransfer.files;
          upload(new Event('submit'));
        }
      });
    });

    Net.watch(['files'], function (topic, data) {
      if (data && data.action === 'poll') return load();
      load();
    }, 12000);
  }

  init().catch(function (err) {
    console.error(err);
    Core.toast('Files could not start: ' + err.message, 'bad');
  });
})();
