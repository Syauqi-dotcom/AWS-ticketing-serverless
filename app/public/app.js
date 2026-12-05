// Tiket Lab web UI. Plain browser JS on top of the REST API.
// Lenis smooths page scrolling, GSAP runs the load entrance and the summary figures,
// Motion animates rows, panels and toasts. Every library is optional: if one fails to
// load, the page still works without that motion.
(() => {
  'use strict';

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hasGsap = typeof window.gsap !== 'undefined' && !reduceMotion;
  const hasMotion = typeof window.Motion !== 'undefined' && !reduceMotion;
  const EASE = [0.22, 1, 0.36, 1];
  const POLL_MS = 15000;

  const LABEL = {
    status: { open: 'Dibuka', in_progress: 'Dikerjakan', closed: 'Selesai' },
    priority: { low: 'Rendah', medium: 'Sedang', high: 'Tinggi' }
  };
  const STATUS_ORDER = ['open', 'in_progress', 'closed'];
  const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };
  // The one action a row offers, moving the ticket along its lifecycle
  const NEXT = {
    open: { status: 'in_progress', label: 'Kerjakan', icon: 'i-arrow', done: 'mulai dikerjakan' },
    in_progress: { status: 'closed', label: 'Selesaikan', icon: 'i-check', done: 'ditandai selesai' },
    closed: { status: 'open', label: 'Buka lagi', icon: 'i-undo', done: 'dibuka lagi' }
  };

  const $ = sel => document.querySelector(sel);
  const els = {
    conn: $('#conn'), connText: $('#conn-text'),
    list: $('#list'), empty: $('#empty'), emptyText: $('#empty-text'), emptyAction: $('#empty-action'),
    tabs: $('#tabs'), search: $('#search'), sort: $('#sort'), sortLabel: $('#sort-label'), refresh: $('#refresh'),
    side: $('#side'), create: $('#create-form'), createTitleError: $('#create-title-error'),
    detail: $('#detail'), detailTitleError: $('#detail-title-error'),
    dTag: $('#d-tag'), dClose: $('#d-close'), dSteps: $('#d-steps'), dSave: $('#d-save'),
    dCreated: $('#d-created'), dUpdated: $('#d-updated'), dDelete: $('#d-delete'),
    toasts: $('#toasts'),
    figures: { open: $('#n-open'), in_progress: $('#n-progress'), closed: $('#n-closed'), total: $('#n-total') },
    strip: { open: $('#s-open'), in_progress: $('#s-progress'), closed: $('#s-closed') }
  };

  const state = {
    tickets: [], filter: '', query: '', sort: 'newest',
    selectedId: null, seen: new Set(), loaded: false, syncedAt: null, busy: new Set()
  };

  let lenis = null;

  // ---------- API ----------

  async function api(method, path, body) {
    let res;
    try {
      res = await fetch(path, {
        method,
        cache: 'no-store',
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined
      });
    } catch {
      throw new Error('Server tidak terjangkau. Periksa koneksi lalu coba lagi');
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (res.status === 404) throw Object.assign(new Error('Tiket ini sudah dihapus orang lain'), { gone: true });
    if (!res.ok) throw new Error(data.error || `Permintaan gagal (${res.status})`);
    return data;
  }

  async function checkHealth() {
    try {
      const res = await fetch('/health', { cache: 'no-store' });
      els.conn.dataset.state = res.ok ? 'ok' : 'down';
      els.connText.textContent = res.ok ? 'Database terhubung' : 'Database tidak menjawab';
    } catch {
      els.conn.dataset.state = 'down';
      els.connText.textContent = 'Server tidak terjangkau';
    }
  }

  // ---------- Formatting ----------

  // Tickets are shown by their sequential number (#1, #2, ...). An id the list no longer
  // holds falls back to the first characters of its UUID.
  const codeOf = t => (t.ticketNo != null ? `#${t.ticketNo}` : '#' + t.ticketId.slice(0, 4).toUpperCase());
  const shortCode = id => codeOf(state.tickets.find(t => t.ticketId === id) || { ticketId: id });
  // Exact times, in the viewer's time zone: "02 Des, 21.17" in the list, with year and seconds on hover
  const dtf = new Intl.DateTimeFormat('id', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const dtfFull = new Intl.DateTimeFormat('id', { dateStyle: 'full', timeStyle: 'medium' });

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    }
    node.append(...children.filter(Boolean));
    return node;
  }

  function icon(id) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#' + id);
    svg.append(use);
    return svg;
  }

  // ---------- Toasts ----------

  function toast(message, kind = 'ok') {
    const node = el('div', { class: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' },
      icon(kind === 'error' ? 'i-alert' : 'i-check'),
      el('span', { text: message })
    );
    els.toasts.append(node);
    while (els.toasts.children.length > 3) els.toasts.firstElementChild.remove();
    if (hasMotion) window.Motion.animate(node, { opacity: [0, 1], y: [8, 0] }, { duration: 0.3, ease: EASE });

    setTimeout(async () => {
      if (hasMotion && node.isConnected) {
        await window.Motion.animate(node, { opacity: 0, y: 4 }, { duration: 0.2, ease: EASE }).finished;
      }
      node.remove();
    }, kind === 'error' ? 6000 : 3200);
  }

  // ---------- Summary ----------

  const shown = { open: 0, in_progress: 0, closed: 0, total: 0 };

  function counts() {
    const c = { open: 0, in_progress: 0, closed: 0 };
    for (const t of state.tickets) c[t.status]++;
    return c;
  }

  function renderSummary() {
    const c = counts();
    const total = state.tickets.length;
    const next = { ...c, total };

    for (const key of Object.keys(next)) {
      const node = els.figures[key];
      if (hasGsap && shown[key] !== next[key]) {
        const obj = { v: shown[key] };
        gsap.to(obj, {
          v: next[key], duration: 0.5, ease: 'power3.out',
          onUpdate: () => { node.textContent = Math.round(obj.v); }
        });
      } else {
        node.textContent = next[key];
      }
      shown[key] = next[key];
    }

    let x = 0;
    for (const key of STATUS_ORDER) {
      const width = total ? (c[key] / total) * 1000 : 0;
      const rect = els.strip[key];
      if (hasGsap) gsap.to(rect, { attr: { x, width }, duration: 0.5, ease: 'power3.out' });
      else { rect.setAttribute('x', x); rect.setAttribute('width', width); }
      x += width;
    }

    els.tabs.querySelectorAll('[data-count]').forEach(n => {
      n.textContent = n.dataset.count ? c[n.dataset.count] : total;
    });
    document.querySelectorAll('.figure').forEach(f => f.setAttribute('aria-pressed', String(!!f.dataset.filter && f.dataset.filter === state.filter)));
  }

  // ---------- List ----------

  function visibleTickets() {
    const q = state.query.trim().toLowerCase();
    const number = /^#?\d+$/.test(q) ? q.replace('#', '') : null; // "12" or "#12" finds ticket #12
    let items = state.tickets.filter(t =>
      (!state.filter || t.status === state.filter) &&
      (!q || t.title.toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q) ||
        (number !== null && String(t.ticketNo) === number))
    );
    if (state.sort === 'oldest') {
      items = [...items].sort((a, b) => (a.ticketNo ?? 0) - (b.ticketNo ?? 0));
    } else if (state.sort === 'priority') {
      items = [...items].sort((a, b) =>
        PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
        STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
        new Date(b.createdAt) - new Date(a.createdAt));
    }
    return items;
  }

  function rowFor(t) {
    const next = NEXT[t.status];
    const busy = state.busy.has(t.ticketId);
    const action = el('button', {
      class: 'row-action', type: 'button', 'data-action': next.status,
      'aria-label': `${next.label} ${codeOf(t)}`
    }, icon(next.icon), el('span', { text: next.label }));
    if (busy) action.disabled = true;

    return el('li', {
      class: 'row', 'data-id': t.ticketId, 'data-status': t.status, tabindex: '0',
      'aria-current': String(t.ticketId === state.selectedId)
    },
      el('span', { class: 'tag', text: codeOf(t) }),
      el('div', { class: 'row-main' },
        el('p', { class: 'row-title', text: t.title }),
        t.description ? el('p', { class: 'row-desc', text: t.description }) : null
      ),
      el('span', { class: `prio prio-${t.priority}` }, el('span', { class: 'dot' }), LABEL.priority[t.priority]),
      el('span', { class: `status status-${t.status}` }, LABEL.status[t.status]),
      el('span', { class: 'row-end' },
        el('time', { class: 'time', datetime: t.createdAt, title: dtfFull.format(new Date(t.createdAt)), text: dtf.format(new Date(t.createdAt)) }),
        action
      )
    );
  }

  function renderList() {
    const items = visibleTickets();
    const fresh = [];
    const focusedId = document.activeElement?.closest?.('.row')?.dataset.id;

    els.list.setAttribute('aria-busy', 'false');
    els.list.replaceChildren(...items.map(t => {
      const row = rowFor(t);
      if (!state.seen.has(t.ticketId)) fresh.push(row);
      return row;
    }));
    state.tickets.forEach(t => state.seen.add(t.ticketId));
    if (focusedId) els.list.querySelector(`.row[data-id="${focusedId}"]`)?.focus({ preventScroll: true });

    // Empty states say why the list is empty and offer the way out
    els.empty.hidden = items.length > 0;
    els.emptyAction.hidden = true;
    if (!items.length) {
      if (state.query) {
        els.emptyText.textContent = `Tidak ada tiket yang cocok dengan “${state.query.trim()}”`;
        showEmptyAction('Hapus pencarian', () => setQuery(''));
      } else if (state.filter) {
        els.emptyText.textContent = `Tidak ada tiket berstatus ${LABEL.status[state.filter].toLowerCase()}`;
        showEmptyAction('Lihat semua tiket', () => setFilter(''));
      } else {
        els.emptyText.textContent = 'Belum ada laporan';
        showEmptyAction('Buat laporan pertama', focusCreate);
      }
    }

    if (hasMotion && fresh.length) {
      const { animate, stagger } = window.Motion;
      animate(fresh.slice(0, 6), { opacity: [0, 1], y: [8, 0] }, { duration: 0.4, ease: EASE, delay: stagger(0.05) });
    }
  }

  function showEmptyAction(label, fn) {
    els.emptyAction.textContent = label;
    els.emptyAction.onclick = fn;
    els.emptyAction.hidden = false;
  }

  function render() {
    renderSummary();
    renderList();
  }

  function flashRow(id) {
    const row = els.list.querySelector(`.row[data-id="${id}"]`);
    if (!row) return;
    row.classList.add('row-flash');
    setTimeout(() => row.classList.remove('row-flash'), 1200);
  }

  // ---------- Loading and syncing ----------

  async function load({ quiet = false } = {}) {
    try {
      const fresh = await api('GET', '/tickets');
      if (!state.loaded) fresh.forEach(t => state.seen.add(t.ticketId)); // the page already enters as a whole
      const changed = !state.loaded || JSON.stringify(fresh) !== JSON.stringify(state.tickets);
      state.tickets = fresh;
      state.loaded = true;
      state.syncedAt = Date.now();
      updateSynced();
      if (!changed) return;
      render();

      if (state.selectedId) {
        const t = state.tickets.find(x => x.ticketId === state.selectedId);
        if (!t) {
          closeDetail();
          if (quiet) toast('Tiket yang kamu buka dihapus dari perangkat lain', 'error');
        } else if (!isDirty()) {
          fillDetail(t);
        }
      }
    } catch (err) {
      if (!state.loaded) {
        els.list.replaceChildren();
        els.empty.hidden = false;
        els.emptyText.textContent = err.message;
        showEmptyAction('Coba lagi', () => load());
      } else if (!quiet) {
        toast(err.message, 'error');
      }
    }
  }

  function updateSynced() {
    if (!state.syncedAt) return;
    const s = Math.round((Date.now() - state.syncedAt) / 1000);
    els.conn.title = s < 5 ? 'Diperbarui barusan' : `Diperbarui ${s} detik lalu`;
  }

  // ---------- Side panel ----------

  function swapPanel(show, hide) {
    if (!hide.hidden && hasMotion) {
      const { animate } = window.Motion;
      animate(hide, { opacity: 0, y: -6 }, { duration: 0.16, ease: EASE }).finished.then(() => {
        hide.hidden = true;
        show.hidden = false;
        animate(show, { opacity: [0, 1], y: [6, 0] }, { duration: 0.3, ease: EASE });
      });
    } else {
      hide.hidden = true;
      show.hidden = false;
    }
  }

  function currentTicket() {
    return state.tickets.find(x => x.ticketId === state.selectedId);
  }

  function detailValues() {
    const f = els.detail.elements;
    return { title: f.title.value.trim(), description: f.description.value.trim() || null, priority: f.priority.value };
  }

  function isDirty() {
    const t = currentTicket();
    if (!t || els.detail.hidden) return false;
    const v = detailValues();
    return v.title !== t.title || v.description !== (t.description || null) || v.priority !== t.priority;
  }

  function fillDetail(t) {
    const f = els.detail.elements;
    els.dTag.textContent = codeOf(t);
    f.title.value = t.title;
    f.description.value = t.description || '';
    f.priority.value = t.priority;
    els.dCreated.textContent = dtf.format(new Date(t.createdAt));
    els.dCreated.title = dtfFull.format(new Date(t.createdAt));
    els.dUpdated.textContent = dtf.format(new Date(t.updatedAt));
    els.dUpdated.title = dtfFull.format(new Date(t.updatedAt));
    const current = STATUS_ORDER.indexOf(t.status);
    els.dSteps.querySelectorAll('button').forEach((b, i) => {
      b.dataset.done = String(i < current || t.status === 'closed');
      b.dataset.current = String(i === current);
      b.setAttribute('aria-pressed', String(i === current));
    });
    els.detailTitleError.hidden = true;
    els.dSave.disabled = true;
    els.dSave.textContent = 'Simpan perubahan';
    disarmDelete();
  }

  function isNarrow() {
    return window.matchMedia('(max-width: 1080px)').matches;
  }

  function scrollToSide() {
    if (!isNarrow()) return;
    if (lenis) lenis.scrollTo(els.side, { offset: -72, duration: 0.8 });
    else els.side.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
  }

  function openDetail(id) {
    if (id === state.selectedId) return;
    if (isDirty()) toast(`Perubahan di ${shortCode(state.selectedId)} tidak disimpan`, 'error');
    const t = state.tickets.find(x => x.ticketId === id);
    if (!t) return;
    state.selectedId = id;
    fillDetail(t);
    els.list.querySelectorAll('.row').forEach(r => r.setAttribute('aria-current', String(r.dataset.id === id)));
    if (els.detail.hidden) swapPanel(els.detail, els.create);
    else if (hasMotion) window.Motion.animate(els.detail, { opacity: [0.6, 1] }, { duration: 0.2, ease: EASE });
    scrollToSide();
  }

  function closeDetail() {
    state.selectedId = null;
    els.list.querySelectorAll('.row').forEach(r => r.setAttribute('aria-current', 'false'));
    if (!els.detail.hidden) swapPanel(els.create, els.detail);
  }

  function focusCreate() {
    closeDetail();
    setTimeout(() => {
      scrollToSide();
      els.create.elements.title.focus({ preventScroll: isNarrow() });
    }, hasMotion ? 400 : 0);
  }

  function replaceTicket(updated) {
    state.tickets = state.tickets.map(t => (t.ticketId === updated.ticketId ? updated : t));
    render();
    if (state.selectedId === updated.ticketId) fillDetail(updated);
  }

  function removeLocal(id) {
    state.tickets = state.tickets.filter(t => t.ticketId !== id);
    if (state.selectedId === id) closeDetail();
    render();
  }

  // ---------- Actions ----------

  async function changeStatus(id, status) {
    const t = state.tickets.find(x => x.ticketId === id);
    if (!t || t.status === status || state.busy.has(id)) return;
    state.busy.add(id);
    renderList();
    try {
      const updated = await api('PUT', `/tickets/${id}`, { status });
      state.busy.delete(id);
      replaceTicket(updated);
      flashRow(id);
      const verb = NEXT[t.status].status === status
        ? NEXT[t.status].done
        : `dipindah ke ${LABEL.status[status].toLowerCase()}`;
      toast(`${shortCode(id)} ${verb}`);
    } catch (err) {
      state.busy.delete(id);
      if (err.gone) removeLocal(id);
      else renderList();
      toast(err.message, 'error');
    }
  }

  els.create.addEventListener('submit', async e => {
    e.preventDefault();
    const f = els.create.elements;
    const title = f.title.value.trim();
    if (!title) {
      els.createTitleError.hidden = false;
      f.title.setAttribute('aria-invalid', 'true');
      f.title.focus();
      return;
    }
    const submit = els.create.querySelector('[type="submit"]');
    submit.disabled = true;
    submit.querySelector('span').textContent = 'Mengirim';
    try {
      const created = await api('POST', '/tickets', {
        title,
        description: f.description.value.trim() || null,
        priority: f.priority.value
      });
      els.create.reset();
      state.tickets.unshift(created);
      if (state.filter && state.filter !== 'open') setFilter('', { silent: true });
      if (state.query) setQuery('', { silent: true });
      render();
      flashRow(created.ticketId);
      toast(`Laporan ${shortCode(created.ticketId)} terkirim`);
      f.title.focus();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      submit.disabled = false;
      submit.querySelector('span').textContent = 'Kirim laporan';
    }
  });

  els.create.elements.title.addEventListener('input', () => {
    els.createTitleError.hidden = true;
    els.create.elements.title.removeAttribute('aria-invalid');
  });

  els.detail.addEventListener('input', () => {
    els.dSave.disabled = !isDirty();
    els.detailTitleError.hidden = true;
  });

  els.detail.addEventListener('submit', async e => {
    e.preventDefault();
    if (!isDirty()) return;
    const v = detailValues();
    if (!v.title) {
      els.detailTitleError.hidden = false;
      els.detail.elements.title.focus();
      return;
    }
    const id = state.selectedId;
    els.dSave.disabled = true;
    els.dSave.textContent = 'Menyimpan';
    try {
      replaceTicket(await api('PUT', `/tickets/${id}`, v));
      flashRow(id);
      toast(`Perubahan ${shortCode(id)} disimpan`);
    } catch (err) {
      if (err.gone) removeLocal(id);
      toast(err.message, 'error');
      els.dSave.disabled = false;
      els.dSave.textContent = 'Simpan perubahan';
    }
  });

  els.dSteps.addEventListener('click', e => {
    const btn = e.target.closest('button[data-status]');
    if (btn && state.selectedId) changeStatus(state.selectedId, btn.dataset.status);
  });

  // Two clicks to delete, without a blocking browser dialog. The second click must come soon.
  let disarmTimer = null;
  function disarmDelete() {
    clearTimeout(disarmTimer);
    els.dDelete.dataset.armed = 'false';
    els.dDelete.querySelector('span').textContent = 'Hapus';
  }

  els.dDelete.addEventListener('click', async () => {
    if (els.dDelete.dataset.armed !== 'true') {
      els.dDelete.dataset.armed = 'true';
      els.dDelete.querySelector('span').textContent = 'Klik lagi untuk hapus';
      disarmTimer = setTimeout(disarmDelete, 3000);
      return;
    }
    disarmDelete();
    const id = state.selectedId;
    const code = shortCode(id);
    try {
      await api('DELETE', `/tickets/${id}`);
      const row = els.list.querySelector(`.row[data-id="${id}"]`);
      if (row && hasMotion) {
        await window.Motion.animate(row, { opacity: 0, x: -8 }, { duration: 0.2, ease: EASE }).finished;
      }
      removeLocal(id);
      toast(`Laporan ${code} dihapus`);
    } catch (err) {
      if (err.gone) removeLocal(id);
      toast(err.message, 'error');
    }
  });

  els.dClose.addEventListener('click', closeDetail);

  els.list.addEventListener('click', e => {
    const action = e.target.closest('.row-action');
    const row = e.target.closest('.row');
    if (!row || row.classList.contains('row-skeleton')) return;
    if (action) changeStatus(row.dataset.id, action.dataset.action);
    else openDetail(row.dataset.id);
  });

  els.list.addEventListener('keydown', e => {
    const row = e.target.closest('.row');
    if (!row || e.target.closest('.row-action')) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openDetail(row.dataset.id);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const sibling = e.key === 'ArrowDown' ? row.nextElementSibling : row.previousElementSibling;
      sibling?.focus();
    }
  });

  function setFilter(status, { silent = false } = {}) {
    state.filter = status;
    els.tabs.querySelectorAll('.tab').forEach(t => t.setAttribute('aria-selected', String(t.dataset.status === status)));
    if (silent) return;
    state.seen.clear(); // let the filtered rows enter
    render();
  }

  function setQuery(q, { silent = false } = {}) {
    state.query = q;
    els.search.value = q;
    if (!silent) renderList();
  }

  els.tabs.addEventListener('click', e => {
    const tab = e.target.closest('.tab');
    if (tab) setFilter(tab.dataset.status);
  });

  document.querySelectorAll('.figure').forEach(f => f.addEventListener('click', () => {
    setFilter(f.dataset.filter === state.filter ? '' : f.dataset.filter);
  }));

  els.search.addEventListener('input', () => setQuery(els.search.value));
  els.search.addEventListener('keydown', e => {
    if (e.key === 'Escape') { setQuery(''); els.search.blur(); }
  });

  // Click cycles: newest first (#6, #5 ...), number order (#1, #2 ...), priority
  const SORTS = [['newest', 'Terbaru'], ['oldest', 'Nomor urut'], ['priority', 'Prioritas']];
  els.sort.addEventListener('click', () => {
    const i = SORTS.findIndex(([key]) => key === state.sort);
    const [key, label] = SORTS[(i + 1) % SORTS.length];
    state.sort = key;
    els.sort.dataset.sort = key;
    els.sortLabel.textContent = label;
    state.seen.clear(); // rows enter again in their new order
    renderList();
  });

  els.refresh.addEventListener('click', async () => {
    if (hasGsap) gsap.fromTo(els.refresh.querySelector('.icon'), { rotate: 0 }, { rotate: 360, duration: 0.5, ease: 'power3.out' });
    await Promise.all([load(), checkHealth()]);
  });

  // Keyboard: N new report, / search, Esc close
  document.addEventListener('keydown', e => {
    const typing = e.target.closest('input, textarea, [contenteditable]');
    if (e.key === 'Escape') {
      if (state.selectedId && !typing) closeDetail();
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === '/') { e.preventDefault(); els.search.focus(); }
    else if (e.key === 'n' || e.key === 'N') { e.preventDefault(); focusCreate(); }
  });

  window.addEventListener('beforeunload', e => {
    if (isDirty()) e.preventDefault();
  });

  // ---------- Start ----------

  if (typeof window.Lenis !== 'undefined' && !reduceMotion) {
    lenis = new window.Lenis({ autoRaf: true, lerp: 0.12 });
  }

  if (hasGsap) {
    gsap.from('[data-enter]', { opacity: 0, y: 10, duration: 0.5, ease: 'power3.out', stagger: 0.06, clearProps: 'opacity,transform' });
  }

  checkHealth();
  load();

  // Other people use the same board, so keep it in sync while the tab is visible
  setInterval(() => {
    if (document.visibilityState === 'visible') load({ quiet: true });
  }, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { load({ quiet: true }); checkHealth(); }
  });
  setInterval(checkHealth, 30000);
  setInterval(() => {
    updateSynced();
  }, 5000);
})();
