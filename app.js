/* يومي — تطبيق العيلة */
(function () {
  'use strict';

  var sb = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
  });

  var state = {
    user: null,
    profile: null,
    planId: null,
    items: [],
    profiles: [],
    busy: [],
    shared: false,
    view: 'today',
    editing: null,   // item being edited
    kind: 'task'
  };

  /* ---------- helpers ---------- */
  function $(id) { return document.getElementById(id); }

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function todayISO(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  var AR_DAYS = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];
  var AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

  function arDate(d) {
    return AR_DAYS[d.getDay()] + ' ' + d.getDate() + ' ' + AR_MONTHS[d.getMonth()];
  }

  function arTime(hhmm) {
    if (!hhmm) return '';
    var p = hhmm.split(':');
    var h = parseInt(p[0], 10), m = parseInt(p[1], 10);
    var suffix = h < 12 ? 'الصبح' : (h < 17 ? 'بعد الضهر' : 'بالليل');
    var h12 = h % 12; if (h12 === 0) h12 = 12;
    return h12 + ':' + pad(m) + ' ' + suffix;
  }

  function minutesOf(hhmm) {
    if (!hhmm) return null;
    var p = hhmm.split(':');
    return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
  }

  function fromMinutes(m) {
    return pad(Math.floor(m / 60)) + ':' + pad(m % 60);
  }

  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.add('hidden'); }, 2600);
  }

  function show(el) { el.classList.remove('hidden'); }
  function hide(el) { el.classList.add('hidden'); }

  /* ---------- auth ---------- */
  function showLogin(msg) {
    hide($('app'));
    show($('login'));
    if (msg) {
      var e = $('login-error');
      e.textContent = msg;
      show(e);
    }
  }

  $('login-form').addEventListener('submit', async function (ev) {
    ev.preventDefault();
    var btn = $('login-btn');
    var errEl = $('login-error');
    hide(errEl);
    btn.disabled = true;
    btn.textContent = 'بيدخل…';
    var email = $('login-email').value.trim();
    var pass = $('login-password').value;
    var res = await sb.auth.signInWithPassword({ email: email, password: pass });
    btn.disabled = false;
    btn.textContent = 'دخول';
    if (res.error) {
      var m = res.error.message || '';
      if (/invalid login credentials/i.test(m)) m = 'الإيميل أو الباسورد مش مظبوطين.';
      else if (/email not confirmed/i.test(m)) m = 'الإيميل لسه مش متأكد.';
      else if (/failed to fetch|network/i.test(m)) m = 'مفيش اتصال. جرّبي تاني.';
      errEl.textContent = m;
      show(errEl);
      return;
    }
    await boot();
  });

  $('logout-btn').addEventListener('click', async function () {
    hide($('menu'));
    hide($('backdrop'));
    await sb.auth.signOut();
    state.user = null; state.profile = null; state.items = []; state.profiles = [];
    showLogin();
  });

  /* ---------- data ---------- */
  async function ensurePlan(uid) {
    var q = await sb.from('plans').select('id').eq('owner', uid).order('created_at').limit(1);
    if (q.error) throw q.error;
    if (q.data && q.data.length) return q.data[0].id;
    var ins = await sb.from('plans').insert({ owner: uid, title: 'خطتي' }).select('id').single();
    if (ins.error) throw ins.error;
    return ins.data.id;
  }

  async function loadAll() {
    var uid = state.user.id;
    var t = todayISO();

    var profQ = await sb.from('profiles').select('id, display_name, emoji');
    if (profQ.error) throw profQ.error;
    state.profiles = profQ.data || [];
    state.profile = state.profiles.filter(function (p) { return p.id === uid; })[0] || null;
    if (!state.profile) {
      var e = new Error('no-profile');
      e.code = 'NO_PROFILE';
      throw e;
    }

    state.planId = await ensurePlan(uid);

    var todayQ = await sb.from('items').select('*').eq('item_date', t);
    if (todayQ.error) throw todayQ.error;

    var undatedQ = await sb.from('items').select('*').is('item_date', null);
    if (undatedQ.error) throw undatedQ.error;

    var busyQ = await sb.rpc('family_busy', { d: t });
    if (busyQ.error) { state.busy = []; } else { state.busy = busyQ.data || []; }

    var all = (todayQ.data || []).concat(undatedQ.data || []);
    var seen = {};
    var t2 = todayISO();
    state.items = all.filter(function (it) {
      if (seen[it.id]) return false;
      seen[it.id] = true;
      if (it.item_date === null) {
        if (it.kind === 'event') return false;
        if (it.kind === 'task' && it.done && it.done_on !== t2) return false;
      }
      return true;
    });
  }

  /* ---------- render ---------- */
  function isDoneToday(it) {
    if (it.kind !== 'habit') return !!it.done;
    return !!it.done && it.done_on === todayISO();
  }

  function myItems() {
    return state.items.filter(function (it) { return it.owner === state.user.id; });
  }

  function render() {
    var now = new Date();
    $('today-date').textContent = arDate(now);
    var name = state.profile ? state.profile.display_name : '';
    var hour = now.getHours();
    var greet = hour < 12 ? 'صباح الخير' : (hour < 18 ? 'نهارك سعيد' : 'مساء الخير');
    $('greeting').textContent = greet + (name ? ' يا ' + name.split(' ')[0] : '');
    if (state.profile && state.profile.emoji) $('menu-btn').textContent = state.profile.emoji;

    renderToday();
    renderFamily();
    renderMenu();
  }

  function renderMenu() {
    if (!state.profile) return;
    $('menu-name').textContent = state.profile.display_name;
    $('menu-email').textContent = state.user.email || '';
  }

  function renderToday() {
    var items = myItems();
    var tasks = items.filter(function (i) { return i.kind === 'task'; });
    var events = items.filter(function (i) { return i.kind === 'event'; });
    var habits = items.filter(function (i) { return i.kind === 'habit'; });

    tasks.sort(function (a, b) {
      var da = isDoneToday(a) ? 1 : 0, db = isDoneToday(b) ? 1 : 0;
      if (da !== db) return da - db;
      return (a.sort || 0) - (b.sort || 0) || a.created_at.localeCompare(b.created_at);
    });
    events.sort(function (a, b) {
      var ma = minutesOf(a.item_time); var mb = minutesOf(b.item_time);
      if (ma === null) ma = 24 * 60; if (mb === null) mb = 24 * 60;
      return ma - mb;
    });

    var doneCount = tasks.filter(isDoneToday).length;
    var openTasks = tasks.length - doneCount;

    $('tasks-count').textContent = tasks.length;
    $('events-count').textContent = events.length;
    $('habits-count').textContent = habits.length;

    /* subline */
    var parts = [];
    if (openTasks) parts.push(openTasks + ' مهام');
    if (events.length) parts.push(events.length + ' مواعيد');
    var habitsOpen = habits.filter(function (h) { return !isDoneToday(h); }).length;
    if (habitsOpen) parts.push(habitsOpen + ' عادات');
    $('subline').textContent = parts.length ? parts.join(' · ') + ' عليك النهاردة' : 'مفيش حاجة عليك النهاردة';

    /* progress */
    var pct = tasks.length ? Math.round(doneCount / tasks.length * 100) : 0;
    $('bar-fill').style.width = pct + '%';
    $('progress-text').textContent = tasks.length ? (doneCount + ' من ' + tasks.length + ' خلصتوا') : 'لسه مفيش مهام';

    /* hero */
    var heroItem = null;
    var nextEvent = null;
    var nowMin = new Date().getHours() * 60 + new Date().getMinutes();
    for (var i = 0; i < events.length; i++) {
      var mm = minutesOf(events[i].item_time);
      if (mm === null || mm >= nowMin - 30) { nextEvent = events[i]; break; }
    }
    var openList = tasks.filter(function (t) { return !isDoneToday(t); });
    if (openList.length) heroItem = openList[0];
    else if (nextEvent) heroItem = nextEvent;

    var hero = $('hero');
    if (!heroItem) {
      var nothing = (tasks.length + events.length + habits.length) === 0;
      $('hero-title').textContent = nothing ? 'ابدئي بأول حاجة' : 'خلصتي كل حاجة النهاردة 🎉';
      $('hero-sub').textContent = nothing ? 'دوسي + تحت واكتبي مهمة أو ميعاد أو عادة' : 'خدي نفس… أو زوّدي حاجة جديدة من +';
      hero.classList.add('is-done');
      hide($('hero-btn'));
    } else {
      hero.classList.remove('is-done');
      show($('hero-btn'));
      $('hero-title').textContent = heroItem.title;
      var sub = [];
      if (heroItem.kind === 'event' && heroItem.item_time) sub.push(arTime(heroItem.item_time));
      if (heroItem.notes) sub.push(heroItem.notes);
      if (heroItem.kind === 'task') sub.push('مهمة');
      $('hero-sub').textContent = sub.join(' · ');
      $('hero-btn').onclick = function () { toggleItem(heroItem); };
    }

    /* tasks list */
    var tl = $('tasks-list');
    tl.innerHTML = '';
    tasks.forEach(function (it) { tl.appendChild(taskRow(it)); });
    $('tasks-empty').classList.toggle('hidden', tasks.length > 0);

    /* events list */
    var el = $('events-list');
    el.innerHTML = '';
    events.forEach(function (it) { el.appendChild(eventRow(it)); });
    $('events-empty').classList.toggle('hidden', events.length > 0);

    /* habits */
    var hl = $('habits-list');
    hl.innerHTML = '';
    habits.forEach(function (it) { hl.appendChild(habitChip(it)); });
    $('habits-empty').classList.toggle('hidden', habits.length > 0);
  }

  function taskRow(it) {
    var row = document.createElement('li');
    row.className = 'row' + (isDoneToday(it) ? ' done' : '');
    var chk = document.createElement('button');
    chk.className = 'check';
    chk.setAttribute('aria-label', 'تم');
    chk.addEventListener('click', function (e) { e.stopPropagation(); toggleItem(it); });
    var main = document.createElement('div');
    main.className = 'row-main';
    var t = document.createElement('div');
    t.className = 'row-title';
    t.textContent = it.title;
    main.appendChild(t);
    if (it.notes || it.shared) {
      var m = document.createElement('div');
      m.className = 'row-meta';
      if (it.shared) {
        var sh = document.createElement('span');
        sh.className = 'tag-shared';
        sh.textContent = 'مشترك';
        m.appendChild(sh);
      }
      if (it.notes) {
        var s = document.createElement('span');
        s.className = 'meta-text';
        s.textContent = it.notes;
        m.appendChild(s);
      }
      main.appendChild(m);
    }
    row.appendChild(chk);
    row.appendChild(main);
    row.addEventListener('click', function () { openSheet(it); });
    return row;
  }

  function eventRow(it) {
    var row = document.createElement('li');
    row.className = 'event';
    var tm = document.createElement('div');
    tm.className = 'time';
    if (it.item_time) {
      var tp = arTime(it.item_time).split(' ');
      tm.innerHTML = tp[0] + '<small>' + (tp[1] || '') + '</small>';
    } else {
      tm.textContent = '—';
    }
    var main = document.createElement('div');
    main.className = 'event-main';
    var t = document.createElement('div');
    t.className = 'event-title';
    t.textContent = it.title;
    main.appendChild(t);
    if (it.shared) {
      var sh2 = document.createElement('span');
      sh2.className = 'tag-shared';
      sh2.textContent = 'مشترك';
      sh2.style.marginTop = '6px';
      sh2.style.display = 'inline-block';
      main.appendChild(sh2);
    }
    if (it.notes) {
      var n = document.createElement('div');
      n.className = 'meta-text';
      n.style.marginTop = '4px';
      n.textContent = it.notes;
      main.appendChild(n);
    }
    row.appendChild(tm);
    row.appendChild(main);
    row.addEventListener('click', function () { openSheet(it); });
    return row;
  }

  function habitChip(it) {
    var b = document.createElement('button');
    var on = isDoneToday(it);
    b.className = 'habit' + (on ? ' on' : '');
    var n = document.createElement('div');
    n.className = 'hname';
    n.textContent = it.title;
    var s = document.createElement('div');
    s.className = 'hstate';
    s.textContent = on ? 'تم النهاردة ✓' : 'لسه';
    b.appendChild(n);
    b.appendChild(s);
    b.addEventListener('click', function () { toggleItem(it); });
    b.addEventListener('contextmenu', function (e) { e.preventDefault(); openSheet(it); });
    return b;
  }

  /* ---------- family ---------- */
  function renderFamily() {
    var list = $('family-list');
    list.innerHTML = '';
    var busyBy = {};
    (state.busy || []).forEach(function (b) {
      busyBy[b.owner] = busyBy[b.owner] || [];
      busyBy[b.owner].push(b.t);
    });

    state.profiles.forEach(function (p) {
      var sharedItems = state.items.filter(function (i) { return i.owner === p.id && i.shared; });
      var busyCount = (busyBy[p.id] || []).length;

      var row = document.createElement('li');
      row.className = 'family-row';
      var em = document.createElement('div');
      em.className = 'fam-emoji';
      em.textContent = p.emoji || '🙂';
      var main = document.createElement('div');
      main.className = 'fam-main';
      var nm = document.createElement('div');
      nm.className = 'fam-name';
      nm.textContent = p.display_name + (p.id === state.user.id ? ' (إنتي)' : '');
      var sub = document.createElement('div');
      sub.className = 'fam-sub';
      var bits = [];
      if (busyCount) bits.push(busyCount + (busyCount === 1 ? ' ميعاد' : ' مواعيد'));
      if (sharedItems.length) bits.push(sharedItems.length + ' مشترك');
      sub.textContent = bits.length ? bits.join(' · ') : 'يومه فاضي';
      main.appendChild(nm);
      main.appendChild(sub);

      sharedItems.slice(0, 4).forEach(function (it) {
        var chip = document.createElement('div');
        chip.className = 'fam-item';
        var tm = it.item_time ? arTime(it.item_time).split(' ')[0] + ' · ' : '';
        chip.textContent = tm + it.title;
        main.appendChild(chip);
      });

      row.appendChild(em);
      row.appendChild(main);
      list.appendChild(row);
    });

    $('family-empty').classList.toggle('hidden', state.profiles.length > 0);

    /* free slots: now (or 9:00) to 22:00 minus every member's busy times */
    var now = new Date();
    var startMin = Math.max(9 * 60, now.getHours() * 60 + now.getMinutes());
    var endMin = 22 * 60;
    var busy = [];
    (state.busy || []).forEach(function (b) {
      var s2 = minutesOf(b.t);
      if (s2 !== null) busy.push([s2, s2 + 60]);
    });
    busy.sort(function (a, b) { return a[0] - b[0]; });

    var free = [];
    var cur = startMin;
    busy.forEach(function (b) {
      if (b[0] > cur) free.push([cur, Math.min(b[0], endMin)]);
      cur = Math.max(cur, b[1]);
    });
    if (cur < endMin) free.push([cur, endMin]);
    free = free.filter(function (f) { return f[1] - f[0] >= 45; });

    var fl = $('free-list');
    fl.innerHTML = '';
    if (!free.length) {
      var d = document.createElement('div');
      d.className = 'free-slot';
      d.textContent = 'مفيش فراغ كفاية النهاردة';
      fl.appendChild(d);
    } else {
      free.slice(0, 3).forEach(function (f) {
        var row = document.createElement('div');
        row.className = 'free-slot';
        var dot = document.createElement('span');
        dot.className = 'free-dot';
        var txt = document.createElement('span');
        txt.innerHTML = '<b>' + arTime(fromMinutes(f[0])) + '</b> لحد <b>' + arTime(fromMinutes(f[1])) + '</b>';
        row.appendChild(dot);
        row.appendChild(txt);
        fl.appendChild(row);
      });
    }
  }

  /* ---------- views ---------- */
  document.querySelectorAll('.tab').forEach(function (btn) {
    btn.addEventListener('click', function () {
      state.view = btn.getAttribute('data-view');
      document.querySelectorAll('.tab').forEach(function (b) { b.classList.remove('active'); });
      btn.classList.add('active');
      $('view-today').classList.toggle('hidden', state.view !== 'today');
      $('view-family').classList.toggle('hidden', state.view !== 'family');
      window.scrollTo(0, 0);
    });
  });

  /* ---------- sheet ---------- */
  function openSheet(item) {
    state.editing = item || null;
    state.kind = item ? item.kind : 'task';
    $('sheet-title').textContent = item ? 'تعديل' : 'حاجة جديدة';
    $('f-title').value = item ? item.title : '';
    $('f-notes').value = item ? (item.notes || '') : '';
    $('f-date').value = item ? (item.item_date || todayISO()) : todayISO();
    $('f-time').value = item && item.item_time ? item.item_time.slice(0, 5) : '';
    setKind(state.kind);
    setShare(item ? !!item.shared : false);
    $('sheet-delete').classList.toggle('hidden', !item);
    show($('backdrop'));
    show($('sheet'));
    setTimeout(function () { $('f-title').focus(); }, 120);
  }

  function closeSheet() {
    hide($('sheet'));
    hide($('backdrop'));
    state.editing = null;
  }

  function shareHint() {
    if (state.shared) return 'هيظهر باسمه للعيلة في تاب «العيلة».';
    return state.kind === 'event'
      ? 'مش هيظهر للعيلة — بس وقتك هيبان إنك مشغولة.'
      : 'مش هيظهر للعيلة.';
  }

  function setShare(v) {
    state.shared = v;
    document.querySelectorAll('#share-switch button').forEach(function (b) {
      b.classList.toggle('on', (b.getAttribute('data-share') === '1') === v);
    });
    $('share-hint').textContent = shareHint();
  }

  function setKind(k) {
    state.kind = k;
    document.querySelectorAll('#kind-switch button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-kind') === k);
    });
    if ($('share-hint')) $('share-hint').textContent = shareHint();
  }

  document.querySelectorAll('#kind-switch button').forEach(function (b) {
    b.addEventListener('click', function () { setKind(b.getAttribute('data-kind')); });
  });

  document.querySelectorAll('#share-switch button').forEach(function (b) {
    b.addEventListener('click', function () { setShare(b.getAttribute('data-share') === '1'); });
  });

  $('sheet-close').addEventListener('click', closeSheet);
  $('backdrop').addEventListener('click', function () { closeSheet(); hide($('menu')); });
  $('menu-close').addEventListener('click', function () { hide($('menu')); hide($('backdrop')); });
  $('menu-btn').addEventListener('click', function () { show($('backdrop')); show($('menu')); });
  $('fab').addEventListener('click', function () { openSheet(null); });

  $('sheet-save').addEventListener('click', async function () {
    var title = $('f-title').value.trim();
    if (!title) { toast('اكتبي اسمها الأول'); return; }
    var kind = state.kind;
    var date = $('f-date').value || null;
    var time = $('f-time').value || null;
    if (kind === 'habit') date = null;

    var payload = {
      kind: kind,
      title: title,
      notes: $('f-notes').value.trim() || null,
      item_date: date,
      item_time: kind === 'habit' ? null : time,
      shared: !!state.shared,
      updated_at: new Date().toISOString()
    };

    var res;
    if (state.editing) {
      res = await sb.from('items').update(payload).eq('id', state.editing.id);
    } else {
      payload.plan_id = state.planId;
      payload.owner = state.user.id;
      res = await sb.from('items').insert(payload);
    }
    if (res.error) { toast('محصلش حفظ: ' + res.error.message); return; }
    var wasEdit = !!state.editing;
    closeSheet();
    await refresh();
    toast(wasEdit ? 'اتعدلت' : 'اتضافت');
  });

  $('sheet-delete').addEventListener('click', async function () {
    if (!state.editing) return;
    if (!confirm('تمسحي «' + state.editing.title + '»؟')) return;
    var res = await sb.from('items').delete().eq('id', state.editing.id);
    if (res.error) { toast('محصلش مسح: ' + res.error.message); return; }
    closeSheet();
    await refresh();
    toast('اتمسحت');
  });

  async function toggleItem(it) {
    var done = isDoneToday(it);
    var payload = done
      ? { done: false, done_on: null, updated_at: new Date().toISOString() }
      : { done: true, done_on: todayISO(), updated_at: new Date().toISOString() };
    var res = await sb.from('items').update(payload).eq('id', it.id);
    if (res.error) { toast('محصلش: ' + res.error.message); return; }
    await refresh();
  }

  async function refresh() {
    try {
      await loadAll();
      render();
    } catch (e) {
      if (e && e.code === 'NO_PROFILE') {
        try { await sb.auth.signOut(); } catch (ignore) {}
        state.user = null; state.profile = null; state.items = []; state.profiles = [];
        showLogin('الحساب ده مش متاح — سجّلي دخول تاني.');
        return;
      }
      toast('مشكلة في التحميل: ' + (e.message || e));
    }
  }

  /* ---------- boot ---------- */
  async function boot() {
    var s = await sb.auth.getSession();
    if (!s.data || !s.data.session) { showLogin(); return; }
    state.user = s.data.session.user;
    hide($('login'));
    show($('app'));
    await refresh();
  }

  sb.auth.onAuthStateChange(function (event, session) {
    if (event === 'SIGNED_OUT') showLogin();
  });

  boot();
})();
