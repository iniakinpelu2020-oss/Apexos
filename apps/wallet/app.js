/* Apex Vault & Ledger - internal credits, escrow and an audit trail.
 *
 * Every row is an immutable transaction record. A transfer settles at once; an
 * escrow row is held until the parties release or cancel it. Balances are
 * computed from the records themselves, so the numbers can always be rebuilt
 * from the history.
 *
 * This is a ledger between people on one trusted server, not a bank: PocketBase
 * rules limit who can write, but the amounts are not enforced by a server-side
 * money engine. Keep it on your own LAN.
 */
(function () {
  'use strict';

  var Net = window.ApexNet;
  var Local = window.ApexLocal;
  var Core = window.ApexCore;

  var me = null;
  var users = {};
  var rows = [];
  var filterMode = 'all';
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

  function nameOf(id) {
    if (id === me.id) return 'You';
    var user = users[id];
    return user ? Core.displayName(user) : 'Member';
  }

  /* ---------- balances ---------- */

  function settle(list) {
    var settledIn = 0, settledOut = 0, heldOut = 0, funded = 0;
    list.forEach(function (row) {
      var amount = Number(row.amount) || 0;
      /* A top-up is a funding row, not a payment: it adds to the balance and is
         never counted as an outgoing transfer, even though it names its owner
         on both sides. */
      if (row.kind === 'topup') {
        if (row.status === 'settled' && row.to_user === me.id) funded += amount;
        return;
      }
      if (row.status === 'settled') {
        if (row.to_user === me.id) settledIn += amount;
        if (row.from_user === me.id) settledOut += amount;
      } else if (row.status === 'held' && row.from_user === me.id) {
        heldOut += amount;
      }
    });
    return {
      available: funded + settledIn - settledOut - heldOut,
      held: heldOut,
      net: funded + settledIn - settledOut
    };
  }

  function paintBalances() {
    var sums = settle(rows);
    dom.balance.textContent = Core.money(sums.available);
    dom.held.textContent = Core.money(sums.held);
    dom.earned.textContent = Core.money(sums.net);
  }

  /* ---------- ledger ---------- */

  async function loadLedger() {
    var server = null;
    try {
      server = (await Net.list('transactions', {
        filter: '(from_user = ' + quote(me.id) + ' || to_user = ' + quote(me.id) + ')',
        sort: '-created',
        perPage: 200,
        expand: 'from_user,to_user'
      })).items || [];
    } catch (err) { /* offline */ }

    if (server) {
      await Local.putMany('transactions', server);
      server.forEach(function (row) {
        if (row.expand) {
          if (row.expand.from_user) rememberUser(row.expand.from_user);
          if (row.expand.to_user) rememberUser(row.expand.to_user);
        }
      });
      rows = server;
    } else {
      rows = (await Local.all('transactions')).filter(function (row) {
        return row.from_user === me.id || row.to_user === me.id;
      }).sort(function (a, b) { return String(b.created || '').localeCompare(String(a.created || '')); });
    }
    paintBalances();
    renderLedger();
  }

  function renderLedger() {
    dom.ledger.innerHTML = '';
    var list = rows.filter(function (row) {
      if (filterMode === 'sent') return row.from_user === me.id;
      if (filterMode === 'received') return row.to_user === me.id;
      if (filterMode === 'escrow') return row.kind === 'escrow';
      return true;
    });
    dom.ledgerEmpty.hidden = list.length > 0;

    list.forEach(function (row) {
      var mine = row.from_user === me.id;
      var amount = Number(row.amount) || 0;
      var counterparty = row.kind === 'topup' ? me.id : (mine ? row.to_user : row.from_user);
      var sign = row.kind === 'topup' ? '+' : (mine ? '−' : '+');

      var status = Core.el('span', { class: 'badge ' + row.status, text: row.status });
      var actions = Core.el('div', { class: 'row' });

      if (row.kind === 'escrow' && row.status === 'held') {
        if (mine) {
          actions.appendChild(Core.el('button', {
            class: 'btn btn-quiet', type: 'button', text: 'Cancel',
            onclick: function () { cancelEscrow(row); }
          }));
        }
        if (row.to_user === me.id || mine) {
          actions.appendChild(Core.el('button', {
            class: 'btn btn-primary', type: 'button', text: 'Release',
            onclick: function () { releaseEscrow(row); }
          }));
        }
      }

      var receipt = Core.el('button', { class: 'btn btn-quiet', type: 'button', text: 'Receipt', onclick: function () { showReceipt(row); } });

      var tr = Core.el('tr', null, [
        Core.el('td', { class: 'small muted', text: Core.rel(row.created) }),
        Core.el('td', { text: row.kind }),
        Core.el('td', { text: nameOf(counterparty) }),
        Core.el('td', { class: 'num', text: sign + Core.money(amount) }),
        Core.el('td', null, [status]),
        Core.el('td', null, [actions, receipt])
      ]);
      dom.ledger.appendChild(tr);
    });
  }

  function showReceipt(row) {
    var body = Core.el('div');
    body.innerHTML = [
      '<p class="muted small">Receipt ' + Core.esc(row.id) + '</p>',
      '<table class="table">',
      '<tr><td>Kind</td><td>' + Core.esc(row.kind) + '</td></tr>',
      '<tr><td>Status</td><td>' + Core.esc(row.status) + '</td></tr>',
      '<tr><td>From</td><td>' + Core.esc(nameOf(row.from_user)) + '</td></tr>',
      '<tr><td>To</td><td>' + Core.esc(nameOf(row.to_user)) + '</td></tr>',
      '<tr><td>Amount</td><td>' + Core.money(row.amount) + ' credits</td></tr>',
      '<tr><td>Note</td><td>' + Core.esc(row.note || '—') + '</td></tr>',
      '<tr><td>Created</td><td>' + Core.esc(row.created || '') + '</td></tr>',
      '<tr><td>Reference</td><td>' + Core.esc(row.ref || '—') + '</td></tr>',
      '</table>'
    ].join('');
    Core.modal('Receipt', body);
  }

  /* ---------- writes ---------- */

  function selectedRecipient() {
    var id = dom.sendTo.value;
    if (!id) {
      Core.toast('Pick a person first.', 'bad');
      return null;
    }
    if (id === me.id) {
      Core.toast('Pick someone else.', 'bad');
      return null;
    }
    return id;
  }

  function draft(kind, status) {
    var to = selectedRecipient();
    if (!to) return null;
    var amount = Core.credits(dom.sendAmount.value);
    if (!amount) {
      Core.toast('Enter an amount above zero.', 'bad');
      return null;
    }
    var sums = settle(rows);
    if (kind !== 'transfer' || status === 'settled') {
      if (amount > sums.available) {
        Core.toast('Not enough credits. Available: ' + Core.money(sums.available), 'bad');
        return null;
      }
    }
    return {
      from_user: me.id,
      to_user: to,
      amount: amount,
      kind: kind,
      status: status,
      note: dom.sendNote.value.trim(),
      client_id: Core.uid()
    };
  }

  async function submit(kind, status) {
    var data = draft(kind, status);
    if (!data) return;
    try {
      var record = await Net.create('transactions', data);
      rows.unshift(record);
      await Local.put('transactions', record);
      clearForm();
      paintBalances();
      renderLedger();
      Core.toast(kind === 'escrow' ? 'Credits held in escrow.' : 'Credits sent.');
    } catch (err) {
      if (err.offline) {
        await Local.queue({ collection: 'transactions', data: data, client_id: data.client_id });
        rows.unshift({
          id: data.client_id,
          from_user: data.from_user,
          to_user: data.to_user,
          amount: data.amount,
          kind: data.kind,
          status: 'held',
          note: data.note,
          created: new Date().toISOString(),
          pending: true
        });
        clearForm();
        paintBalances();
        renderLedger();
        Core.toast('Saved offline. It sends when the server is back.');
      } else {
        Core.toast(err.message, 'bad');
      }
    }
  }

  function clearForm() {
    dom.sendAmount.value = '';
    dom.sendNote.value = '';
  }

  /* Funding writes a real ledger row, so the balance always has a reason. */
  async function fund() {
    var amount = Core.credits(dom.sendAmount.value);
    if (!amount) return Core.toast('Enter an amount above zero first.', 'bad');
    var data = {
      from_user: me.id,
      to_user: me.id,
      amount: amount,
      kind: 'topup',
      status: 'settled',
      note: dom.sendNote.value.trim() || 'Account funding',
      client_id: Core.uid()
    };
    try {
      var record = await Net.create('transactions', data);
      rows.unshift(record);
      await Local.put('transactions', record);
      clearForm();
      paintBalances();
      renderLedger();
      Core.toast('Added ' + Core.money(amount) + ' credits.');
    } catch (err) {
      Core.toast(err.offline ? 'Funding needs the server.' : err.message, 'bad');
    }
  }

  async function releaseEscrow(row) {
    try {
      var release = await Net.create('transactions', {
        from_user: row.from_user,
        to_user: row.to_user,
        amount: row.amount,
        kind: 'release',
        status: 'settled',
        note: 'Released from escrow',
        ref: row.id,
        client_id: Core.uid()
      });
      await Net.update('transactions', row.id, { status: 'released' });
      await loadLedger();
      Core.toast('Escrow released.');
      return release;
    } catch (err) {
      Core.toast(err.message, 'bad');
    }
  }

  async function cancelEscrow(row) {
    if (!window.confirm('Cancel this escrow and return the credits?')) return;
    try {
      await Net.update('transactions', row.id, { status: 'cancelled' });
      await loadLedger();
      Core.toast('Escrow cancelled.');
    } catch (err) {
      Core.toast(err.message, 'bad');
    }
  }

  /* ---------- file hub ---------- */

  async function loadFiles() {
    var list = [];
    try {
      list = (await Net.list('files', { sort: '-created', perPage: 6 })).items || [];
      await Local.putMany('files', list);
    } catch (err) {
      list = (await Local.all('files')).sort(function (a, b) {
        return String(b.created || '').localeCompare(String(a.created || ''));
      }).slice(0, 6);
    }
    dom.recentFiles.innerHTML = '';
    dom.filesEmpty.hidden = list.length > 0;
    list.forEach(function (file) {
      var url = Net.fileUrl(file, file.file);
      dom.recentFiles.appendChild(Core.el('div', { class: 'file-row' }, [
        Core.el('div', { class: 'file-icon', text: '📄' }),
        Core.el('div', { class: 'grow' }, [
          Core.el('div', { class: 'file-name', text: file.name || file.file }),
          Core.el('div', { class: 'muted small', text: (file.owner === me.id ? 'You' : nameOf(file.owner)) + ' · ' + Core.bytes(file.size) })
        ]),
        url ? Core.el('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener', text: 'Open' }) : null
      ]));
    });
  }

  /* ---------- people ---------- */

  function fillRecipients() {
    var people = Object.keys(users).map(function (id) { return users[id]; }).filter(function (user) {
      return user.id !== me.id;
    });
    people.sort(function (a, b) { return Core.displayName(a).localeCompare(Core.displayName(b)); });
    dom.sendTo.innerHTML = '';
    if (!people.length) {
      dom.sendTo.appendChild(Core.el('option', { value: '', text: 'No other accounts yet' }));
      return;
    }
    dom.sendTo.appendChild(Core.el('option', { value: '', text: 'Choose a person' }));
    people.forEach(function (user) {
      dom.sendTo.appendChild(Core.el('option', {
        value: user.id,
        text: Core.displayName(user) + (user.handle ? ' (@' + user.handle + ')' : '')
      }));
    });
  }

  async function flushOutbox() {
    var result = await Local.flush(function (row) {
      return Net.createOnce(row.collection, row.data);
    });
    if (result.sent) {
      Core.toast(result.sent + ' queued entry posted.');
      await loadLedger();
    }
  }

  async function init() {
    dom.balance = document.getElementById('balance');
    dom.held = document.getElementById('held');
    dom.earned = document.getElementById('earned');
    dom.ledger = document.getElementById('ledger');
    dom.ledgerEmpty = document.getElementById('ledgerEmpty');
    dom.sendForm = document.getElementById('sendForm');
    dom.sendTo = document.getElementById('sendTo');
    dom.sendAmount = document.getElementById('sendAmount');
    dom.sendNote = document.getElementById('sendNote');
    dom.filter = document.getElementById('filter');
    dom.recentFiles = document.getElementById('recentFiles');
    dom.filesEmpty = document.getElementById('filesEmpty');

    me = await Core.boot({ title: 'Apex Vault & Ledger', subtitle: 'Internal credits, escrow and receipts' });
    await loadUsers();
    fillRecipients();
    await loadLedger();
    await loadFiles();
    await flushOutbox();

    dom.sendForm.addEventListener('submit', function (event) {
      event.preventDefault();
      submit('transfer', 'settled');
    });
    document.getElementById('escrowBtn').addEventListener('click', function () {
      submit('escrow', 'held');
    });
    document.getElementById('fundBtn').addEventListener('click', fund);
    dom.filter.addEventListener('change', function () {
      filterMode = dom.filter.value;
      renderLedger();
    });

    Net.watch(['transactions'], function (topic, data) {
      if (data && data.action === 'poll') { loadLedger(); loadFiles(); return; }
      loadLedger();
    }, 10000);

    window.addEventListener('online', flushOutbox);
  }

  init().catch(function (err) {
    console.error(err);
    Core.toast('Ledger could not start: ' + err.message, 'bad');
  });
})();
