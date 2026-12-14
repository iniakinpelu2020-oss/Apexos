/* Apex Feed - local-first timeline on PocketBase.
 *
 * Posts are cached in IndexedDB, so a phone on the same hotspot can still read
 * the last timeline after the server goes away. New posts written offline wait
 * in the outbox.
 */
(function () {
  'use strict';

  var Net = window.ApexNet;
  var Local = window.ApexLocal;
  var Core = window.ApexCore;

  var me = null;
  var posts = [];
  var users = {};
  var comments = {};
  var openComments = {};
  var media = null;

  var dom = {};

  function quote(value) {
    return '"' + String(value || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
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
      (await Local.all('users')).forEach(function (record) { users[record.id] = record; });
    }
  }

  function note(text) {
    dom.feedNote.textContent = text || '';
  }

  /* ---------- timeline ---------- */

  async function load() {
    var server = null;
    try {
      server = (await Net.list('posts', { sort: '-created', perPage: 60, expand: 'author' })).items || [];
    } catch (err) { /* offline */ }

    if (server) {
      await Local.putMany('posts', server);
      server.forEach(function (post) {
        var author = post.expand && post.expand.author;
        if (author) rememberUser(author);
        if (!users[post.author]) rememberUser({ id: post.author, display_name: 'Member' });
      });
      posts = server;
      note(Net.isLive() ? 'Live' : '');
    } else {
      posts = (await Local.all('posts')).sort(function (a, b) {
        return String(b.created || '').localeCompare(String(a.created || ''));
      });
      note('Offline copy');
    }

    var queued = (await Local.outbox()).filter(function (row) { return row.collection === 'posts'; });
    queued.forEach(function (row) {
      posts.unshift({
        id: row.client_id,
        author: row.data.author,
        text: row.data.text,
        likes: [],
        pending: true,
        created: row.at
      });
    });

    render();
  }

  /* Realtime can deliver our own create before the POST answer, so every
     insert goes through one de-duplicating door. */
  function upsertPost(record) {
    var index = posts.map(function (post) { return post.id; }).indexOf(record.id);
    if (index === -1) posts.unshift(record);
    else posts[index] = Object.assign(posts[index], record);
    render();
  }

  function mediaNode(post) {
    if (!post.media) return null;
    var url = post.pending ? '' : Net.fileUrl(post, post.media);
    if (!url) return null;
    var kind = String(post.kind || 'text');
    if (kind === 'video') return Core.el('video', { src: url, controls: true, preload: 'metadata' });
    return Core.el('img', { src: url, alt: post.text || 'Post image', loading: 'lazy' });
  }

  function render() {
    dom.timeline.innerHTML = '';
    dom.timelineEmpty.hidden = posts.length > 0;

    posts.forEach(function (post) {
      var author = users[post.author] || { id: post.author, display_name: 'Member' };
      var card = Core.el('article', { class: 'card' });
      var head = Core.el('div', { class: 'post-head' }, [
        Core.avatar(author, 38),
        Core.el('div', { class: 'grow' }, [
          Core.el('div', null, [
            Core.el('b', { text: Core.displayName(author) }),
            Core.el('span', { class: 'muted small', text: '  @' + (author.handle || 'member') })
          ]),
          Core.el('div', { class: 'muted small', text: Core.rel(post.created) + (post.pending ? ' · waiting to send' : '') })
        ])
      ]);

      head.addEventListener('click', function () { showProfile(author); });

      card.appendChild(head);

      if (post.text) card.appendChild(Core.el('p', { class: 'post-text', text: post.text }));

      var media = mediaNode(post);
      if (media) card.appendChild(Core.el('div', { class: 'post-media' }, [media]));

      var likes = post.likes || [];
      var likeBtn = Core.el('button', {
        class: 'chip' + (likes.indexOf(me.id) !== -1 ? ' is-on' : ''),
        type: 'button',
        text: '♥ ' + likes.length,
        'aria-pressed': likes.indexOf(me.id) !== -1 ? 'true' : 'false'
      });
      likeBtn.addEventListener('click', function () { toggleLike(post, likeBtn); });

      var commentBtn = Core.el('button', {
        class: 'chip',
        type: 'button',
        text: '💬 ' + (post.comment_count || (comments[post.id] || []).length || 0)
      });
      commentBtn.addEventListener('click', function () { toggleComments(post); });

      var actions = Core.el('div', { class: 'post-actions' }, [likeBtn, commentBtn]);
      if (post.author === me.id) {
        var del = Core.el('button', { class: 'chip', type: 'button', text: 'Delete' });
        del.addEventListener('click', function () { removePost(post); });
        actions.appendChild(del);
      }
      card.appendChild(actions);

      var thread = Core.el('div', { class: 'comments', id: 'comments-' + post.id, hidden: !openComments[post.id] });
      card.appendChild(thread);
      if (openComments[post.id]) loadComments(post, thread);

      dom.timeline.appendChild(card);
    });
  }

  async function toggleLike(post, button) {
    if (post.pending) return Core.toast('Wait for the post to reach the server.', 'bad');
    var likes = (post.likes || []).slice();
    var index = likes.indexOf(me.id);
    if (index === -1) likes.push(me.id); else likes.splice(index, 1);
    button.className = 'chip' + (likes.indexOf(me.id) !== -1 ? ' is-on' : '');
    button.textContent = '♥ ' + likes.length;
    post.likes = likes;
    try {
      await Net.update('posts', post.id, { likes: likes });
      await Local.put('posts', post);
    } catch (err) {
      Core.toast(err.offline ? 'Likes need the server. Try again when it is back.' : err.message, 'bad');
      var back = (post.likes || []).slice();
      var at = back.indexOf(me.id);
      if (at === -1) back.push(me.id); else back.splice(at, 1);
      post.likes = back;
      button.className = 'chip' + (back.indexOf(me.id) !== -1 ? ' is-on' : '');
      button.textContent = '♥ ' + back.length;
    }
  }

  async function removePost(post) {
    if (!window.confirm('Delete this post?')) return;
    try {
      await Net.remove('posts', post.id);
      posts = posts.filter(function (item) { return item.id !== post.id; });
      await Local.remove('posts', post.id);
      render();
      Core.toast('Post deleted.');
    } catch (err) {
      Core.toast(err.message, 'bad');
    }
  }

  /* ---------- comments ---------- */

  function toggleComments(post) {
    openComments[post.id] = !openComments[post.id];
    var thread = document.getElementById('comments-' + post.id);
    if (!thread) return;
    thread.hidden = !openComments[post.id];
    if (openComments[post.id]) loadComments(post, thread);
  }

  async function loadComments(post, thread) {
    thread.innerHTML = '';
    var list = comments[post.id];
    if (!list) {
      try {
        list = (await Net.list('comments', {
          filter: 'post = ' + quote(post.id),
          sort: 'created',
          perPage: 100,
          expand: 'author'
        })).items || [];
        await Local.putMany('comments', list);
        list.forEach(function (comment) {
          var author = comment.expand && comment.expand.author;
          if (author) rememberUser(author);
        });
      } catch (err) {
        list = (await Local.all('comments')).filter(function (comment) { return comment.post === post.id; });
      }
      comments[post.id] = list;
    }

    list.forEach(function (comment) {
      thread.appendChild(Core.el('div', { class: 'comment' }, [
        Core.avatar(users[comment.author] || { display_name: 'Member' }, 24),
        Core.el('div', null, [
          Core.el('span', { class: 'who', text: Core.displayName(users[comment.author]) + ' ' }),
          Core.el('span', { text: comment.text })
        ])
      ]));
    });

    if (!list.length) thread.appendChild(Core.el('p', { class: 'muted small', text: 'No replies yet.' }));

    var form = Core.el('form', { class: 'row', style: 'margin-top:6px' });
    var input = Core.el('input', { class: 'input grow', placeholder: 'Write a reply', 'aria-label': 'Reply' });
    form.appendChild(input);
    form.appendChild(Core.el('button', { class: 'btn', type: 'submit', text: 'Reply' }));
    form.addEventListener('submit', async function (event) {
      event.preventDefault();
      var text = input.value.trim();
      if (!text) return;
      input.value = '';
      try {
        var record = await Net.create('comments', { post: post.id, author: me.id, text: text });
        if (!list.some(function (item) { return item.id === record.id; })) list.push(record);
        comments[post.id] = list;
        await Local.put('comments', record);
        openComments[post.id] = true;
        render();
      } catch (err) {
        Core.toast(err.offline ? 'Replies need the server.' : err.message, 'bad');
      }
    });
    thread.appendChild(form);
  }

  /* ---------- profile ---------- */

  function showProfile(user) {
    var mine = posts.filter(function (post) { return post.author === user.id; });
    var body = Core.el('div', { class: 'stack' });
    body.appendChild(Core.el('div', { class: 'row' }, [
      Core.avatar(user, 56),
      Core.el('div', null, [
        Core.el('div', { style: 'font-size:16px;font-weight:650', text: Core.displayName(user) }),
        Core.el('div', { class: 'muted small', text: '@' + (user.handle || 'member') }),
        Core.el('div', { class: 'muted small', text: (user.last_seen ? 'Last seen ' + Core.rel(user.last_seen) : 'No presence yet') })
      ])
    ]));
    body.appendChild(Core.el('p', { class: 'muted small', text: mine.length + (mine.length === 1 ? ' post' : ' posts') + ' on this timeline' }));
    mine.slice(0, 5).forEach(function (post) {
      body.appendChild(Core.el('div', { class: 'card', style: 'padding:10px' }, [
        Core.el('p', { class: 'post-text', style: 'margin:0', text: post.text || '(media post)' }),
        Core.el('p', { class: 'muted small', style: 'margin:4px 0 0', text: Core.rel(post.created) })
      ]));
    });
    if (user.id === me.id) {
      body.appendChild(Core.el('a', { class: 'btn', href: '/apps/server/', text: 'Server settings' }));
    }
    Core.modal('Profile', body);
  }

  /* ---------- compose ---------- */

  async function publish(event) {
    event.preventDefault();
    var text = dom.postText.value.trim();
    var file = media;
    if (!text && !file) return Core.toast('Write something or add a photo.', 'bad');

    dom.postBtn.disabled = true;
    var data = {
      author: me.id,
      text: text,
      kind: file ? (/^video\//.test(file.type) ? 'video' : 'image') : 'text',
      likes: [],
      client_id: Core.uid()
    };

    try {
      var record;
      if (file) {
        record = await Net.create('posts', data, { file: file, name: file.name });
      } else {
        record = await Net.create('posts', data);
      }
      record.expand = { author: users[me.id] };
      await Local.put('posts', record);
      dom.postText.value = '';
      media = null;
      dom.mediaInput.value = '';
      dom.mediaNote.textContent = '';
      upsertPost(record);
      Core.toast('Posted.');
    } catch (err) {
      if (err.offline && !file) {
        await Local.queue({ collection: 'posts', data: data, client_id: data.client_id });
        posts.unshift({ id: data.client_id, author: me.id, text: text, likes: [], pending: true, created: new Date().toISOString() });
        dom.postText.value = '';
        render();
        Core.toast('Saved on this device. It posts when the server is back.');
      } else {
        Core.toast(err.offline ? 'Photos need the server. Text posts queue offline.' : err.message, 'bad');
      }
    } finally {
      dom.postBtn.disabled = false;
    }
  }

  /* ---------- realtime ---------- */

  function onRealtime(topic, data) {
    if (data && data.action === 'poll') return load();
    if (!data || !data.record) return;
    var record = data.record;

    if (record.text !== undefined || record.likes !== undefined) {
      if (data.action === 'delete') {
        posts = posts.filter(function (post) { return post.id !== record.id; });
        render();
      } else {
        upsertPost(record);
      }
    }

    if (record.post) {
      var list = comments[record.post] || [];
      if (!list.some(function (item) { return item.id === record.id; })) list.push(record);
      comments[record.post] = list;
      if (openComments[record.post]) {
        var thread = document.getElementById('comments-' + record.post);
        var post = posts.filter(function (item) { return item.id === record.post; })[0];
        if (thread && post) loadComments(post, thread);
      }
    }
  }

  async function flushOutbox() {
    var result = await Local.flush(function (row) {
      return Net.createOnce(row.collection, row.data);
    });
    if (result.sent) {
      Core.toast(result.sent + ' queued post published.');
      load();
    }
  }

  async function init() {
    dom.timeline = document.getElementById('timeline');
    dom.timelineEmpty = document.getElementById('timelineEmpty');
    dom.postText = document.getElementById('postText');
    dom.mediaInput = document.getElementById('mediaInput');
    dom.mediaNote = document.getElementById('mediaNote');
    dom.postBtn = document.getElementById('postBtn');
    dom.feedNote = document.getElementById('feedNote');

    me = await Core.boot({ title: 'Apex Feed', subtitle: 'Your local network timeline' });
    await loadUsers();
    await load();
    await flushOutbox();

    document.getElementById('composer').addEventListener('submit', publish);
    document.getElementById('refreshBtn').addEventListener('click', function () { load(); flushOutbox(); });

    dom.mediaInput.addEventListener('change', function () {
      media = dom.mediaInput.files[0] || null;
      dom.mediaNote.textContent = media ? media.name + ' · ' + Core.bytes(media.size) : '';
    });

    Net.watch(['posts', 'comments'], onRealtime, 9000);
    window.addEventListener('online', flushOutbox);
    document.addEventListener('apex-outbox-rejected', function (event) {
      Core.toast('A queued post was rejected: ' + event.detail.error.message, 'bad');
    });
  }

  init().catch(function (err) {
    console.error(err);
    Core.toast('Feed could not start: ' + err.message, 'bad');
  });
})();
