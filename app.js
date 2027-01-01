(function () {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var LOCAL_STORAGE_KEY = 'ca-final-crack-it-state-v1';
  var VALID_THEMES = new Set(['obsidian-gold', 'mocha-taupe', 'slate-indigo', 'parchment-light']);
  var VALID_CLASS_STATUS = new Set(['pending', 'watching', 'completed']);
  var VALID_TEST_STATUS = new Set(['pending', 'appeared']);
  var VALID_CORE_SUBJECTS = new Set(['fr', 'afm', 'audit', 'dt', 'idt']);
  var VALID_MAIN_TABS = new Set(['classes', 'revisions', 'overall', 'shield']);
  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  var collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

  var STAGES = [
    { key: 'classes', label: 'Classes', short: 'Cls', weight: 30, barClass: '' },
    { key: 'r1', label: 'Revision 1', short: 'R1', weight: 20, barClass: 'bar-r1', checkClass: 'c-r1' },
    { key: 'r2', label: 'Revision 2', short: 'R2', weight: 15, barClass: 'bar-r2', checkClass: 'c-r2' },
    { key: 'r3', label: 'Revision 3', short: 'R3', weight: 15, barClass: 'bar-r3', checkClass: 'c-r3' },
    { key: 'r4', label: 'Revision 4 (Bonus)', short: 'R4', weight: 10, barClass: 'bar-r4', checkClass: 'c-r4' },
    { key: 't1', label: 'Test 1', short: 'T1', weight: 10, barClass: 'bar-t1', checkClass: 'c-t1' },
    { key: 't2', label: 'Test 2', short: 'T2', weight: 10, barClass: 'bar-t2', checkClass: 'c-t2' },
  ];
  var REV_KEYS = ['r1', 'r2', 'r3', 'r4', 't1', 't2'];
  var MAX_SCALE = 110;
  var EXAM_TARGET_MS = new Date(2027, 4, 1, 0, 0, 0, 0).getTime();
  var countdownInterval = null;

  var DATA = window.CA_TRACKER_DATA;
  if (!DATA || !Array.isArray(DATA.subjects)) return;

  // Derive chapter/topic groupings per subject for Tab 2 & Tab 3
  var subjectTopics = new Map();
  var topicById = new Map();
  var totalTopicsCount = 0;

  function makeSlug(subId, name, used) {
    var base = String(name || 'topic')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 44) || 'topic';
    var id = subId + '-t-' + base;
    var n = 2;
    while (used.has(id)) {
      id = subId + '-t-' + base.slice(0, 38) + '-' + n;
      n += 1;
    }
    used.add(id);
    return id;
  }

  function buildTopicGroups() {
    DATA.subjects.forEach(function (sub) {
      var list = [];
      if (Array.isArray(sub.revisionTopics)) {
        var rowById = new Map();
        sub.rows.forEach(function (r) { rowById.set(r.id, r); });
        sub.revisionTopics.forEach(function (def) {
          var linkedRows = [];
          var units = 0;
          var seconds = 0;
          (def.rowIds || []).forEach(function (rid) {
            var r = rowById.get(rid);
            if (!r) return;
            linkedRows.push(r);
            units += sub.id === 'afm' ? r.lectures : 1;
            seconds += r.seconds || 0;
          });
          var avgVal = typeof def.avgMarks === 'number' ? def.avgMarks : null;
          var entry = {
            id: def.id,
            subjectId: sub.id,
            name: def.name,
            section: def.section || '',
            rows: linkedRows,
            manual: Boolean(def.manual) || linkedRows.length === 0,
            avgMarks: avgVal,
            tier: def.tier || '',
            weight: avgVal !== null ? (avgVal > 0 ? avgVal : 0.5) : 1,
            units: units,
            seconds: seconds,
          };
          list.push(entry);
          topicById.set(entry.id, entry);
        });
      } else {
        var byName = new Map();
        var usedIds = new Set();
        sub.rows.forEach(function (row) {
          if (row.kind === 'test') return;
          var name = row.chapter || row.topic || 'General';
          var entry = byName.get(name);
          if (!entry) {
            entry = {
              id: makeSlug(sub.id, name, usedIds),
              subjectId: sub.id,
              name: name,
              section: row.section || '',
              rows: [],
              manual: false,
              avgMarks: null,
              tier: '',
              weight: 1,
              units: 0,
              seconds: 0,
            };
            byName.set(name, entry);
            list.push(entry);
            topicById.set(entry.id, entry);
          }
          entry.rows.push(row);
          entry.units += sub.id === 'afm' ? row.lectures : 1;
          entry.seconds += row.seconds || 0;
        });
      }
      subjectTopics.set(sub.id, list);
      totalTopicsCount += list.length;
    });
  }

  buildTopicGroups();

  var state = createDefaultState();
  var saveTimer = null;
  var activeNoteTarget = null;
  var auditSectionFilter = 'all';
  var classesSearch = '';
  var classesStatusFilter = 'all';
  var revSearch = '';
  var revStatusFilter = 'all';
  var heroCountRaf = null;
  var lastHeroRenderedVal = 0;
  var chartRange = '30';
  var stateLoaded = false;
  var lastSnapshotDate = '';
  var lastOverallStats = null;
  var serverApiAvailable = window.location.protocol.startsWith('http') &&
    (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');

  // Live DOM lookup maps
  var classRowRefs = new Map();
  var testRowRefs = new Map();
  var classMetaRefs = new Map();
  var classSubTabBadges = new Map();
  var revRowRefs = new Map();
  var revMetaRefs = new Map();
  var revSubTabBadges = new Map();
  var overallRingCardRefs = new Map();
  var stageBarRefs = new Map();

  function createDefaultState() {
    var theme = document.documentElement.dataset.theme || 'obsidian-gold';
    return {
      version: 2,
      theme: VALID_THEMES.has(theme) ? theme : 'obsidian-gold',
      colorScheme: getSchemeForTheme(theme),
      activeSubject: 'all',
      activeMainTab: 'classes',
      activeClassSubject: 'fr',
      activeRevSubject: 'fr',
      motionPaused: document.documentElement.dataset.motion === 'paused',
      examRemarks: '',
      items: {},
      tests: {},
      revisions: {},
      history: {},
      randomizer: {
        activeSubject: 'fr',
        mcqMode: 'individual',
        sourceFilter: 'all',
        noRepeat: true,
        mcqAttempts: {},
        descAttempts: {},
        usedMcqs: [],
        usedCases: [],
        usedDesc: [],
        streakDates: [],
        history: [],
        lastDraw: null,
      },
      updatedAt: null,
    };
  }

  function getSchemeForTheme(theme) {
    return theme === 'parchment-light' ? 'light' : 'dark';
  }

  function sanitizeState(raw) {
    var clean = createDefaultState();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return clean;

    if (VALID_THEMES.has(raw.theme)) {
      clean.theme = raw.theme;
      clean.colorScheme = getSchemeForTheme(raw.theme);
    }
    if (VALID_MAIN_TABS.has(raw.activeMainTab)) clean.activeMainTab = raw.activeMainTab;
    if (VALID_CORE_SUBJECTS.has(raw.activeClassSubject)) clean.activeClassSubject = raw.activeClassSubject;
    if (VALID_CORE_SUBJECTS.has(raw.activeRevSubject)) clean.activeRevSubject = raw.activeRevSubject;
    if (typeof raw.motionPaused === 'boolean') clean.motionPaused = raw.motionPaused;
    if (typeof raw.examRemarks === 'string') clean.examRemarks = raw.examRemarks.slice(0, 300);

    if (raw.items && typeof raw.items === 'object' && !Array.isArray(raw.items)) {
      Object.keys(raw.items).forEach(function (id) {
        var e = raw.items[id];
        if (!e || typeof e !== 'object' || Array.isArray(e)) return;
        var cs = VALID_CLASS_STATUS.has(e.classStatus) ? e.classStatus : 'pending';
        var as = e.appStatus === 'practiced' || e.appStatus === 'revised' ? e.appStatus : 'none';
        var dt = typeof e.date === 'string' && DATE_RE.test(e.date) ? e.date : '';
        var nt = typeof e.notes === 'string' ? e.notes.slice(0, 500) : '';
        if (cs !== 'pending' || as !== 'none' || dt !== '' || nt !== '') {
          clean.items[id] = { classStatus: cs, appStatus: as, date: dt, notes: nt };
        }
      });
    }

    if (raw.tests && typeof raw.tests === 'object' && !Array.isArray(raw.tests)) {
      Object.keys(raw.tests).forEach(function (id) {
        var t = raw.tests[id];
        if (!t || typeof t !== 'object' || Array.isArray(t)) return;
        var st = VALID_TEST_STATUS.has(t.status) ? t.status : 'pending';
        var sc = typeof t.score === 'string' ? t.score.slice(0, 40) : '';
        var dt = typeof t.date === 'string' && DATE_RE.test(t.date) ? t.date : '';
        if (st !== 'pending' || sc !== '' || dt !== '') {
          clean.tests[id] = { status: st, score: sc, date: dt };
        }
      });
    }

    if (raw.revisions && typeof raw.revisions === 'object' && !Array.isArray(raw.revisions)) {
      Object.keys(raw.revisions).forEach(function (id) {
        var rv = raw.revisions[id];
        if (!rv || typeof rv !== 'object' || Array.isArray(rv)) return;
        var cleaned = {
          cls: Boolean(rv.cls),
          r1: Boolean(rv.r1),
          r2: Boolean(rv.r2),
          r3: Boolean(rv.r3),
          r4: Boolean(rv.r4),
          t1: Boolean(rv.t1),
          t2: Boolean(rv.t2),
        };
        if (cleaned.cls || cleaned.r1 || cleaned.r2 || cleaned.r3 || cleaned.r4 || cleaned.t1 || cleaned.t2) {
          clean.revisions[id] = cleaned;
        }
      });
    }

    if (raw.history && typeof raw.history === 'object' && !Array.isArray(raw.history)) {
      var histKeys = Object.keys(raw.history).filter(function (d) { return DATE_RE.test(d); }).sort().slice(-730);
      histKeys.forEach(function (d) {
        var h = raw.history[d];
        if (!h || typeof h !== 'object' || Array.isArray(h)) return;
        var entry = {};
        if (typeof h.overall === 'number' && Number.isFinite(h.overall)) {
          entry.overall = Math.round(Math.max(0, Math.min(MAX_SCALE, h.overall)) * 10) / 10;
        }
        if (typeof h.classes === 'number' && Number.isFinite(h.classes)) {
          entry.classes = Math.round(Math.max(0, Math.min(100, h.classes)) * 10) / 10;
        }
        if (entry.overall !== undefined || entry.classes !== undefined) {
          clean.history[d] = entry;
        }
      });
    }

    if (raw.randomizer && typeof raw.randomizer === 'object' && !Array.isArray(raw.randomizer)) {
      var rr = raw.randomizer;
      var cr = clean.randomizer;
      if (rr.activeSubject === 'fr' || rr.activeSubject === 'afm' || rr.activeSubject === 'audit') cr.activeSubject = rr.activeSubject;
      if (rr.mcqMode === 'individual' || rr.mcqMode === 'case') cr.mcqMode = rr.mcqMode;
      if (typeof rr.sourceFilter === 'string' && rr.sourceFilter) cr.sourceFilter = rr.sourceFilter.slice(0, 60);
      if (typeof rr.noRepeat === 'boolean') cr.noRepeat = rr.noRepeat;
      if (rr.mcqAttempts && typeof rr.mcqAttempts === 'object' && !Array.isArray(rr.mcqAttempts)) cr.mcqAttempts = rr.mcqAttempts;
      if (rr.descAttempts && typeof rr.descAttempts === 'object' && !Array.isArray(rr.descAttempts)) cr.descAttempts = rr.descAttempts;
      if (Array.isArray(rr.usedMcqs)) cr.usedMcqs = rr.usedMcqs;
      if (Array.isArray(rr.usedCases)) cr.usedCases = rr.usedCases;
      if (Array.isArray(rr.usedDesc)) cr.usedDesc = rr.usedDesc;
      if (Array.isArray(rr.streakDates)) cr.streakDates = rr.streakDates;
      if (Array.isArray(rr.history)) cr.history = rr.history.slice(-200);
      if (rr.lastDraw && typeof rr.lastDraw === 'object') cr.lastDraw = rr.lastDraw;
    }

    if (typeof raw.updatedAt === 'string') clean.updatedAt = raw.updatedAt;
    return clean;
  }

  function getItemState(id) {
    return state.items[id] || { classStatus: 'pending', appStatus: 'none', date: '', notes: '' };
  }

  function getTestState(id) {
    return state.tests[id] || { status: 'pending', score: '', date: '' };
  }

  function getRevState(topicId) {
    return state.revisions[topicId] || { cls: false, r1: false, r2: false, r3: false, r4: false, t1: false, t2: false };
  }

  function setItemState(id, patch, silentRefresh) {
    var prev = getItemState(id);
    var next = {
      classStatus: VALID_CLASS_STATUS.has(patch.classStatus) ? patch.classStatus : prev.classStatus,
      appStatus: patch.appStatus === 'practiced' || patch.appStatus === 'revised' || patch.appStatus === 'none'
        ? patch.appStatus
        : prev.appStatus,
      date: typeof patch.date === 'string' && (patch.date === '' || DATE_RE.test(patch.date)) ? patch.date : prev.date,
      notes: typeof patch.notes === 'string' ? patch.notes.slice(0, 500) : prev.notes,
    };
    if (next.classStatus === 'pending' && next.appStatus === 'none' && next.date === '' && next.notes === '') {
      delete state.items[id];
    } else {
      state.items[id] = next;
    }
    syncClassRowUI(id);
    if (!silentRefresh) {
      updateAllViews();
      scheduleSave();
    }
  }

  function setTestState(id, patch) {
    var prev = getTestState(id);
    var next = {
      status: VALID_TEST_STATUS.has(patch.status) ? patch.status : prev.status,
      score: typeof patch.score === 'string' ? patch.score.slice(0, 40) : prev.score,
      date: typeof patch.date === 'string' && (patch.date === '' || DATE_RE.test(patch.date)) ? patch.date : prev.date,
    };
    if (next.status === 'pending' && next.score === '' && next.date === '') {
      delete state.tests[id];
    } else {
      state.tests[id] = next;
    }
    syncTestRowUI(id);
    updateAllViews();
    scheduleSave();
  }

  function setRevField(topicId, field, checked, elToPop) {
    var prev = getRevState(topicId);
    var next = {
      cls: Boolean(prev.cls),
      r1: prev.r1,
      r2: prev.r2,
      r3: prev.r3,
      r4: prev.r4,
      t1: prev.t1,
      t2: prev.t2,
    };
    next[field] = Boolean(checked);
    if (next.cls || next.r1 || next.r2 || next.r3 || next.r4 || next.t1 || next.t2) {
      state.revisions[topicId] = next;
    } else {
      delete state.revisions[topicId];
    }
    if (elToPop && checked) triggerPop(elToPop);
    updateAllViews();
    scheduleSave();
  }

  function triggerPop(node) {
    if (!node || state.motionPaused || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    node.classList.remove('is-popping');
    void node.offsetWidth;
    node.classList.add('is-popping');
  }

  function triggerPanelEnter(panelEl) {
    if (!panelEl || state.motionPaused || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    panelEl.classList.remove('is-entering');
    void panelEl.offsetWidth;
    panelEl.classList.add('is-entering');
  }

  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function formatHoursMinutes(totalSeconds) {
    var hrs = Math.floor(totalSeconds / 3600);
    var mins = Math.floor((totalSeconds % 3600) / 60);
    return hrs + 'h ' + String(mins).padStart(2, '0') + 'm';
  }

  function fmtPct110(val) {
    if (val <= 0) return '0%';
    if (val >= 110) return '110%';
    return val.toFixed(1) + '%';
  }

  function fmtPct100(val) {
    if (val <= 0) return '0%';
    if (val >= 100) return '100%';
    return val < 1 ? val.toFixed(1) + '%' : Math.round(val) + '%';
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function createSvgIcon(paths, size) {
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size || 14));
    svg.setAttribute('height', String(size || 14));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    paths.forEach(function (d) {
      var p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    });
    return svg;
  }

  function isSafeHttpsUrl(url) {
    return typeof url === 'string' && url.indexOf('https://') === 0;
  }

  function setSyncIndicator(label, isSaving) {
    var badge = document.getElementById('sync-badge');
    var text = document.getElementById('sync-label');
    if (text) text.textContent = label;
    if (badge) badge.classList.toggle('is-saving', Boolean(isSaving));
  }

  function saveToLocalStorage() {
    try {
      localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(state));
      localStorage.setItem('ca-tracker-theme', state.theme);
      localStorage.setItem('ca-tracker-color-scheme', state.colorScheme);
      localStorage.setItem('ca-tracker-motion', state.motionPaused ? 'paused' : 'active');
    } catch (_) {
      // Ignore storage quota errors
    }
  }

  function scheduleSave() {
    state.updatedAt = new Date().toISOString();
    saveToLocalStorage();
    if (!serverApiAvailable) {
      setSyncIndicator('Local', false);
      return;
    }
    setSyncIndicator('Saving...', true);
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(async function () {
      try {
        var res = await fetch('/api/state', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(state),
        });
        if (!res.ok) serverApiAvailable = false;
        setSyncIndicator(res.ok ? 'Saved' : 'Local', false);
      } catch (_) {
        serverApiAvailable = false;
        setSyncIndicator('Local', false);
      }
    }, 220);
  }

  async function loadInitialState() {
    var localRaw = null;
    try {
      var lsText = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (lsText) localRaw = JSON.parse(lsText);
    } catch (_) {
      localRaw = null;
    }
    var serverRaw = null;
    if (serverApiAvailable) {
      try {
        var res = await fetch('/api/state', { cache: 'no-store' });
        if (res.ok && (res.headers.get('content-type') || '').indexOf('application/json') !== -1) {
          var payload = await res.json();
          if (payload && payload.state) serverRaw = payload.state;
        } else {
          serverApiAvailable = false;
        }
      } catch (_) {
        serverApiAvailable = false;
        serverRaw = null;
      }
    }
    var chosen = serverRaw || localRaw;
    if (serverRaw && localRaw && localRaw.updatedAt && serverRaw.updatedAt) {
      chosen = localRaw.updatedAt > serverRaw.updatedAt ? localRaw : serverRaw;
    }
    state = sanitizeState(chosen);
    applyTheme(state.theme, false);
    applyMotion(state.motionPaused, false);
    var remarksEl = document.getElementById('exam-remarks-input');
    if (remarksEl) remarksEl.value = state.examRemarks || '';
    setMainTab(state.activeMainTab, false, false);
    setClassSubjectTab(state.activeClassSubject, false, false);
    setRevSubjectTab(state.activeRevSubject, false, false);
    setSyncIndicator(serverApiAvailable ? 'Saved' : 'Local', false);
  }

  function applyTheme(theme, persist) {
    var safeTheme = VALID_THEMES.has(theme) ? theme : 'obsidian-gold';
    state.theme = safeTheme;
    state.colorScheme = getSchemeForTheme(safeTheme);
    document.documentElement.dataset.theme = safeTheme;
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (meta) meta.setAttribute('content', state.colorScheme);
    var select = document.getElementById('theme-select');
    if (select) select.value = safeTheme;
    if (persist) scheduleSave();
  }

  function applyMotion(paused, persist) {
    state.motionPaused = Boolean(paused);
    document.documentElement.dataset.motion = state.motionPaused ? 'paused' : 'active';
    var btn = document.getElementById('motion-toggle-btn');
    var lbl = document.getElementById('motion-toggle-label');
    var icon = document.getElementById('motion-toggle-icon');
    if (lbl) lbl.textContent = state.motionPaused ? 'Play' : 'Pause';
    if (btn) btn.title = state.motionPaused ? 'Resume animations' : 'Pause animations';
    if (icon) {
      icon.replaceChildren();
      if (state.motionPaused) {
        var poly = document.createElementNS(SVG_NS, 'polygon');
        poly.setAttribute('points', '6 4 20 12 6 20 6 4');
        icon.appendChild(poly);
      } else {
        ['6', '14'].forEach(function (x) {
          var rect = document.createElementNS(SVG_NS, 'rect');
          rect.setAttribute('x', x);
          rect.setAttribute('y', '4');
          rect.setAttribute('width', '4');
          rect.setAttribute('height', '16');
          rect.setAttribute('rx', '1');
          icon.appendChild(rect);
        });
      }
    }
    if (persist) scheduleSave();
  }

  // Tab Navigation helpers
  function setMainTab(tabId, persist, animate) {
    var safeTab = VALID_MAIN_TABS.has(tabId) ? tabId : 'classes';
    state.activeMainTab = safeTab;

    document.querySelectorAll('.main-tab[data-main-tab]').forEach(function (btn) {
      var active = btn.dataset.mainTab === safeTab;
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;
    });

    ['classes', 'revisions', 'overall', 'shield'].forEach(function (id) {
      var panel = document.getElementById('panel-' + id);
      if (!panel) return;
      var active = id === safeTab;
      panel.hidden = !active;
      panel.classList.toggle('is-active', active);
      if (active && animate !== false) {
        triggerPanelEnter(panel);
      }
    });

    if (safeTab === 'overall') {
      if (animate !== false && !state.motionPaused && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        lastHeroRenderedVal = 0;
        var gRing = document.getElementById('grand-ring');
        if (gRing) gRing.style.setProperty('--ring-val', '0');
        overallRingCardRefs.forEach(function (ref) {
          ref.ring.style.setProperty('--ring-val', '0');
        });
        requestAnimationFrame(function () {
          requestAnimationFrame(function () {
            updateAllViews(true);
          });
        });
      } else {
        updateAllViews(false);
      }
    }
    if (persist) scheduleSave();
  }

  function setClassSubjectTab(subId, persist, animate) {
    var safe = VALID_CORE_SUBJECTS.has(subId) ? subId : 'fr';
    state.activeClassSubject = safe;

    document.querySelectorAll('#class-sub-tablist .sub-tab').forEach(function (btn) {
      var active = btn.dataset.subject === safe;
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;
    });

    DATA.subjects.forEach(function (sub) {
      var panel = document.getElementById('class-panel-' + sub.id);
      if (!panel) return;
      var active = sub.id === safe;
      panel.hidden = !active;
      if (active && animate !== false) triggerPanelEnter(panel);
    });

    if (persist) scheduleSave();
  }

  function setRevSubjectTab(subId, persist, animate) {
    var safe = VALID_CORE_SUBJECTS.has(subId) ? subId : 'fr';
    state.activeRevSubject = safe;

    document.querySelectorAll('#rev-sub-tablist .sub-tab').forEach(function (btn) {
      var active = btn.dataset.subject === safe;
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
      btn.tabIndex = active ? 0 : -1;
    });

    DATA.subjects.forEach(function (sub) {
      var panel = document.getElementById('rev-panel-' + sub.id);
      if (!panel) return;
      var active = sub.id === safe;
      panel.hidden = !active;
      if (active && animate !== false) triggerPanelEnter(panel);
    });

    if (persist) scheduleSave();
  }

  function wireArrowKeyTabs(tablistEl, onSelect) {
    tablistEl.addEventListener('keydown', function (e) {
      var keys = ['ArrowRight', 'ArrowLeft', 'Home', 'End'];
      if (keys.indexOf(e.key) === -1) return;
      var tabs = Array.prototype.slice.call(tablistEl.querySelectorAll('[role="tab"]'));
      var idx = tabs.indexOf(document.activeElement);
      if (idx === -1) return;
      e.preventDefault();
      var nextIdx = idx;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = tabs.length - 1;
      tabs[nextIdx].focus();
      onSelect(tabs[nextIdx]);
    });
  }

  function createSortIcon() {
    var svg = createSvgIcon(['M12 5v14', 'm18 11-6-6-6 6'], 13);
    svg.classList.add('sort-icon');
    return svg;
  }

  function createCell(label, text, className, dataValue) {
    var td = el('td', className || null, text);
    td.setAttribute('data-label', label);
    if (dataValue !== undefined && dataValue !== null) td.setAttribute('data-value', String(dataValue));
    return td;
  }

  function createProgressEl(value, max, cls) {
    var p = document.createElement('progress');
    p.className = 'styled-progress' + (cls ? ' ' + cls : '');
    p.max = max;
    p.value = value;
    return p;
  }

  // Build Tab 1: Classes (4 Subject Sub-Tabs)
  function getClassColumns(subId) {
    if (subId === 'fr') {
      return [
        { key: 'seq', label: '#', type: 'number', numeric: true, sortable: true },
        { key: 'chapter', label: 'Chapter', type: 'text', sortable: true },
        { key: 'lecture', label: 'Lec', type: 'number', numeric: true, sortable: true },
        { key: 'part', label: 'Pt', type: 'number', numeric: true, sortable: true },
        { key: 'duration', label: 'Time', type: 'number', numeric: true, sortable: true },
        { key: 'classStatus', label: 'Status', type: 'text', sortable: true },
        { key: 'date', label: 'Date', type: 'text', sortable: true },
        { key: 'notes', label: 'Note', type: 'text', sortable: false },
      ];
    }
    if (subId === 'afm') {
      return [
        { key: 'seq', label: '#', type: 'number', numeric: true, sortable: true },
        { key: 'lectureNo', label: 'Lec', type: 'text', sortable: true },
        { key: 'topic', label: 'Topic', type: 'text', sortable: true },
        { key: 'lectures', label: 'Cnt', type: 'number', numeric: true, sortable: true },
        { key: 'hours', label: 'Hrs', type: 'number', numeric: true, sortable: true },
        { key: 'weightage', label: 'Marks', type: 'text', sortable: true },
        { key: 'classStatus', label: 'Status', type: 'text', sortable: true },
        { key: 'date', label: 'Date', type: 'text', sortable: true },
        { key: 'notes', label: 'Note', type: 'text', sortable: false },
      ];
    }
    if (subId === 'audit') {
      return [
        { key: 'seq', label: '#', type: 'number', numeric: true, sortable: true },
        { key: 'section', label: 'Group', type: 'text', sortable: true },
        { key: 'day', label: 'Day', type: 'text', sortable: true },
        { key: 'part', label: 'Pt', type: 'text', numeric: true, sortable: true },
        { key: 'topic', label: 'Topic', type: 'text', sortable: true },
        { key: 'duration', label: 'Time', type: 'number', numeric: true, sortable: true },
        { key: 'classStatus', label: 'Status', type: 'text', sortable: true },
        { key: 'date', label: 'Date', type: 'text', sortable: true },
        { key: 'notes', label: 'Note', type: 'text', sortable: false },
      ];
    }
    return [
      { key: 'no', label: '#', type: 'number', numeric: true, sortable: true },
      { key: 'day', label: 'Day', type: 'text', sortable: true },
      { key: 'topic', label: 'Topic', type: 'text', sortable: true },
      { key: 'duration', label: 'Time', type: 'number', numeric: true, sortable: true },
      { key: 'classStatus', label: 'Status', type: 'text', sortable: true },
      { key: 'date', label: 'Date', type: 'text', sortable: true },
      { key: 'notes', label: 'Note', type: 'text', sortable: false },
    ];
  }

  function renderClassesTab() {
    var tablist = document.getElementById('class-sub-tablist');
    var panelsWrap = document.getElementById('classes-subject-panels');
    tablist.replaceChildren();
    panelsWrap.replaceChildren();
    classRowRefs.clear();
    testRowRefs.clear();
    classMetaRefs.clear();
    classSubTabBadges.clear();

    DATA.subjects.forEach(function (sub, i) {
      var tabBtn = el('button', 'seg-tab sub-tab');
      tabBtn.type = 'button';
      tabBtn.id = 'cls-tab-' + sub.id;
      tabBtn.setAttribute('role', 'tab');
      tabBtn.dataset.subject = sub.id;
      tabBtn.setAttribute('aria-selected', i === 0 ? 'true' : 'false');
      tabBtn.tabIndex = i === 0 ? 0 : -1;
      tabBtn.appendChild(el('span', null, sub.code));
      var pctBadge = el('span', 'sub-tab-pct', '0%');
      tabBtn.appendChild(pctBadge);
      tabBtn.addEventListener('click', function () {
        setClassSubjectTab(sub.id, true, true);
      });
      tablist.appendChild(tabBtn);
      classSubTabBadges.set(sub.id, pctBadge);

      var panel = el('div', 'subject-panel');
      panel.id = 'class-panel-' + sub.id;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', tabBtn.id);
      panel.hidden = i !== 0;

      var card = el('div', 'table-card');
      var header = el('div', 'table-card-header');
      var top = el('div', 'table-card-row');
      var titleRow = el('div', 'table-title-row');
      titleRow.appendChild(el('span', 'subject-code', sub.code));
      titleRow.appendChild(el('h3', 'table-title', sub.title.split('(')[0].trim()));
      top.appendChild(titleRow);

      var metricsInline = el('div', 'table-inline-meta');
      var doneMetric = el('span');
      var hoursMetric = el('span');
      var readyMetric = el('span');
      metricsInline.appendChild(doneMetric);
      metricsInline.appendChild(el('span', 'meta-sep'));
      metricsInline.appendChild(hoursMetric);
      metricsInline.appendChild(el('span', 'meta-sep'));
      metricsInline.appendChild(readyMetric);

      if (sub.id === 'audit') {
        var chips = el('div', 'section-chips');
        chips.setAttribute('role', 'group');
        chips.setAttribute('aria-label', 'Audit sections');
        [
          ['all', 'All'],
          ['Main Batch', 'Main'],
          ['Other Topics', 'Other'],
          ['Other Standards', 'SA 800s'],
        ].forEach(function (pair) {
          var chip = el('button', 'chip-btn' + (pair[0] === 'all' ? ' is-active' : ''), pair[1]);
          chip.type = 'button';
          chip.dataset.auditSection = pair[0];
          chip.addEventListener('click', function () {
            auditSectionFilter = pair[0];
            chips.querySelectorAll('.chip-btn').forEach(function (c) {
              c.classList.toggle('is-active', c.dataset.auditSection === auditSectionFilter);
            });
            applyClassFilters();
          });
          chips.appendChild(chip);
        });
        metricsInline.appendChild(chips);
      }

      if (Array.isArray(sub.links) && sub.links.length > 0) {
        var links = el('div', 'table-links');
        sub.links.forEach(function (lnk) {
          if (!isSafeHttpsUrl(lnk.url)) return;
          var shortLbl = lnk.label.indexOf('Telegram') !== -1 ? 'Telegram'
            : lnk.label.indexOf('Playlist') !== -1 ? 'Playlist'
            : 'YouTube';
          var a = el('a', 'ext-link', shortLbl);
          a.href = lnk.url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          links.appendChild(a);
        });
        metricsInline.appendChild(links);
      }

      top.appendChild(metricsInline);

      var quickGroup = el('div', 'quick-complete-group');
      quickGroup.setAttribute('role', 'group');
      quickGroup.setAttribute('aria-label', 'Quick complete ' + sub.code + (sub.id === 'afm' ? ' rows' : ' lectures'));
      var quickBtns = [5, 10].map(function (count) {
        var btn = el('button', 'quick-btn', '+' + count + ' Done');
        btn.type = 'button';
        btn.dataset.count = String(count);
        btn.addEventListener('click', function () {
          completeNextLectures(sub.id, count);
        });
        quickGroup.appendChild(btn);
        return btn;
      });
      metricsInline.appendChild(el('span', 'meta-sep'));
      metricsInline.appendChild(quickGroup);

      header.appendChild(top);

      var bar = createProgressEl(0, 100, 'bar-xs');
      bar.setAttribute('aria-label', sub.code + ' classes');
      header.appendChild(bar);
      card.appendChild(header);

      var wrapper = el('div', 'table-wrapper');
      wrapper.tabIndex = 0;
      wrapper.setAttribute('role', 'region');
      wrapper.setAttribute('aria-labelledby', 'cls-cap-' + sub.id);

      var table = el('table', 'tracker-table');
      table.id = 'class-table-' + sub.id;
      var caption = el('caption', 'sr-only', sub.title + ' Classes Table');
      caption.id = 'cls-cap-' + sub.id;
      table.appendChild(caption);

      var thead = el('thead');
      var headRow = el('tr');
      getClassColumns(sub.id).forEach(function (col) {
        var th = el('th', col.numeric ? 'num' : null);
        th.setAttribute('scope', 'col');
        th.dataset.type = col.type;
        if (col.sortable) {
          var sortBtn = el('button', 'sort-btn');
          sortBtn.type = 'button';
          sortBtn.setAttribute('commandfor', table.id);
          sortBtn.setAttribute('command', '--sort');
          sortBtn.setAttribute('aria-description', 'Sortable');
          sortBtn.appendChild(el('span', null, col.label));
          sortBtn.appendChild(createSortIcon());
          th.appendChild(sortBtn);
        } else {
          th.textContent = col.label;
        }
        headRow.appendChild(th);
      });
      thead.appendChild(headRow);
      table.appendChild(thead);

      var tbody = el('tbody');
      sub.rows.forEach(function (row, idx) {
        var seq = idx + 1;
        if (sub.id === 'fr' && row.kind === 'test') {
          tbody.appendChild(buildFrTestRow(row, seq));
        } else {
          tbody.appendChild(buildClassRow(sub.id, row, seq));
        }
      });
      table.appendChild(tbody);
      wrapper.appendChild(table);

      var emptyMsg = el('p', 'empty-filter-msg', 'No rows match the active filters in ' + sub.code + '.');
      emptyMsg.hidden = true;
      wrapper.appendChild(emptyMsg);

      var statusLive = el('div', 'sr-only');
      statusLive.setAttribute('role', 'status');

      wireSortableTable(table, tbody, statusLive);
      card.appendChild(wrapper);
      card.appendChild(statusLive);

      var footer = el('div', 'table-card-footer');
      if (sub.id === 'fr' && Array.isArray(sub.upcomingTopics)) {
        footer.appendChild(
          el(
            'span',
            null,
            'Upcoming: ' + sub.upcomingTopics.map(function (u) { return u.topic; }).join(' · ')
          )
        );
      } else if (sub.id === 'afm') {
        footer.appendChild(el('span', null, '82 lecs · 211h · 118 marks'));
      } else if (sub.id === 'audit') {
        footer.appendChild(el('span', null, 'Main · Other Topics · SA 800s'));
      } else if (sub.id === 'idt') {
        footer.appendChild(el('span', null, '70 classes · 140h 00m'));
      } else {
        footer.appendChild(el('span', null, '91 sessions · 199h 28m'));
      }
      var visibleCount = el('span', 'num', '');
      footer.appendChild(visibleCount);
      card.appendChild(footer);

      panel.appendChild(card);
      panelsWrap.appendChild(panel);

      classMetaRefs.set(sub.id, {
        tbody: tbody,
        emptyMsg: emptyMsg,
        doneMetric: doneMetric,
        hoursMetric: hoursMetric,
        readyMetric: readyMetric,
        bar: bar,
        visibleCount: visibleCount,
        quickBtns: quickBtns,
      });
    });

    wireArrowKeyTabs(tablist, function (btn) {
      setClassSubjectTab(btn.dataset.subject, true, true);
    });
  }

  function buildFrTestRow(row, seq) {
    var testOrderMap = {
      'Test 1': 10.5,
      'Test 2': 19.15,
      'Test 3': 26.5,
      'Test 4': 41.5,
      'Test 5': 57.5,
      'Test 6': 67.5,
      'Test 7': 91.5,
    };
    var tr = el('tr', 'test-row');
    tr.dataset.rowId = row.id;
    tr.dataset.kind = 'test';
    tr.dataset.search = (row.testLabel + ' ' + row.chapter).toLowerCase();

    tr.appendChild(createCell('#', seq, 'num', seq));
    var chCell = el('td', 'topic-cell');
    chCell.setAttribute('data-label', 'Chapter / Ind AS');
    chCell.setAttribute('data-value', row.chapter);
    chCell.appendChild(el('span', 'test-badge', row.testLabel));
    chCell.appendChild(document.createTextNode(' ' + row.chapter));
    tr.appendChild(chCell);
    tr.appendChild(createCell('Lecture', '—', 'num', testOrderMap[row.testLabel] || seq));
    tr.appendChild(createCell('Part', '—', 'num', 0));
    tr.appendChild(createCell('Duration', 'Test', 'num', -1));

    var statusTd = el('td');
    statusTd.setAttribute('data-label', 'Class Status');
    statusTd.setAttribute('data-value', 'pending');
    var wrap = el('div', 'status-cell-wrap');
    var check = el('input', 'row-check');
    check.type = 'checkbox';
    check.setAttribute('aria-label', 'Mark ' + row.testLabel + ' appeared');
    var select = el('select', 'inline-select');
    select.setAttribute('aria-label', row.testLabel + ' status');
    [
      ['pending', 'Test Pending'],
      ['appeared', 'Appeared'],
    ].forEach(function (pair) {
      var o = el('option', null, pair[1]);
      o.value = pair[0];
      select.appendChild(o);
    });
    check.addEventListener('change', function () {
      var cur = getTestState(row.id);
      if (check.checked) triggerPop(check);
      setTestState(row.id, {
        status: check.checked ? 'appeared' : 'pending',
        date: check.checked && !cur.date ? todayISO() : cur.date,
      });
    });
    select.addEventListener('change', function () {
      var cur = getTestState(row.id);
      setTestState(row.id, {
        status: select.value,
        date: select.value === 'appeared' && !cur.date ? todayISO() : cur.date,
      });
    });
    wrap.appendChild(check);
    wrap.appendChild(select);
    statusTd.appendChild(wrap);
    tr.appendChild(statusTd);

    var dateTd = el('td');
    dateTd.setAttribute('data-label', 'Date');
    var dateInput = el('input', 'inline-date');
    dateInput.type = 'date';
    dateInput.setAttribute('aria-label', row.testLabel + ' date');
    dateInput.addEventListener('change', function () {
      setTestState(row.id, { date: dateInput.value });
    });
    dateTd.appendChild(dateInput);
    tr.appendChild(dateTd);

    var scoreTd = el('td');
    scoreTd.setAttribute('data-label', 'Notes / Score');
    var scoreInput = el('input', 'inline-score');
    scoreInput.type = 'text';
    scoreInput.maxLength = 40;
    scoreInput.placeholder = 'Score (e.g. 74/100)';
    scoreInput.setAttribute('aria-label', row.testLabel + ' score');
    scoreInput.addEventListener('change', function () {
      setTestState(row.id, { score: scoreInput.value.trim() });
    });
    scoreTd.appendChild(scoreInput);
    tr.appendChild(scoreTd);

    testRowRefs.set(row.id, { tr: tr, statusTd: statusTd, check: check, select: select, dateTd: dateTd, dateInput: dateInput, scoreInput: scoreInput });
    return tr;
  }

  function buildClassRow(subId, row, seq) {
    var tr = el('tr');
    tr.dataset.rowId = row.id;
    tr.dataset.kind = 'lecture';
    var noteTitle = '';

    if (subId === 'fr') {
      noteTitle = row.chapter + ' · Lec ' + row.lecture + ' Part ' + row.part;
      tr.dataset.search = (row.chapter + ' lec ' + row.lecture + ' part ' + row.part).toLowerCase();
      tr.appendChild(createCell('#', seq, 'num', seq));
      tr.appendChild(createCell('Chapter / Ind AS', row.chapter, 'topic-cell', row.chapter));
      tr.appendChild(createCell('Lecture', row.lecture, 'num', row.lecture));
      tr.appendChild(createCell('Part', row.part, 'num', row.part));
      tr.appendChild(createCell('Duration', row.duration || 'TBA', 'num', row.seconds));
    } else if (subId === 'afm') {
      noteTitle = 'AFM Lec ' + row.lectureNo + ' · ' + row.topic;
      tr.dataset.search = (row.lectureNo + ' ' + row.topic + ' ' + row.weightage).toLowerCase();
      tr.appendChild(createCell('#', seq, 'num', seq));
      tr.appendChild(createCell('Lecture No.', row.lectureNo, 'num', seq));
      var topicTd = el('td', 'topic-cell');
      topicTd.setAttribute('data-label', 'Topic Name');
      topicTd.setAttribute('data-value', row.topic);
      topicTd.appendChild(document.createTextNode(row.topic));
      if (isSafeHttpsUrl(row.link)) {
        topicTd.appendChild(document.createTextNode(' '));
        var yt = el('a', 'ext-link', 'YouTube');
        yt.href = row.link;
        yt.target = '_blank';
        yt.rel = 'noopener noreferrer';
        topicTd.appendChild(yt);
      }
      tr.appendChild(topicTd);
      tr.appendChild(createCell('Lectures', row.lectures, 'num', row.lectures));
      tr.appendChild(createCell('Hours', row.hours, 'num', row.hours));
      var weightTd = el('td');
      weightTd.setAttribute('data-label', 'Approx Weightage');
      weightTd.setAttribute('data-value', row.weightage);
      weightTd.appendChild(el('span', 'weight-badge', isSafeHttpsUrl(row.link) ? 'Summary Video' : row.weightage));
      tr.appendChild(weightTd);
    } else if (subId === 'audit') {
      noteTitle = row.section + ' · ' + row.day + (row.part ? ' P' + row.part : '') + ' · ' + row.topic;
      tr.dataset.auditSection = row.section;
      tr.dataset.search = (row.section + ' ' + row.day + ' ' + row.topic).toLowerCase();
      tr.appendChild(createCell('#', seq, 'num', seq));
      var secTd = el('td');
      secTd.setAttribute('data-label', 'Section');
      secTd.setAttribute('data-value', row.section);
      secTd.appendChild(el('span', 'section-pill', row.section));
      tr.appendChild(secTd);
      tr.appendChild(createCell('Day / Session', row.day, null, row.day));
      tr.appendChild(createCell('Part', row.part || '—', 'num', row.part || '0'));
      tr.appendChild(createCell('Topic', row.topic, 'topic-cell', row.topic));
      tr.appendChild(createCell('Duration', row.duration, 'num', row.seconds));
    } else {
      noteTitle = row.day + ' · ' + row.topic;
      tr.dataset.search = (row.no + ' ' + row.day + ' ' + row.topic).toLowerCase();
      tr.appendChild(createCell('No.', row.no, 'num', row.no));
      tr.appendChild(createCell('Day', row.day, null, row.no));
      tr.appendChild(createCell('Topic', row.topic, 'topic-cell', row.topic));
      tr.appendChild(createCell('Duration', row.duration, 'num', row.seconds));
    }

    var statusTd = el('td');
    statusTd.setAttribute('data-label', 'Class Status');
    statusTd.setAttribute('data-value', 'pending');
    var wrap = el('div', 'status-cell-wrap');
    var check = el('input', 'row-check');
    check.type = 'checkbox';
    check.setAttribute('aria-label', 'Mark class completed');
    var select = el('select', 'inline-select');
    select.setAttribute('aria-label', 'Class status');
    [
      ['pending', 'Pending'],
      ['watching', 'Watching'],
      ['completed', 'Completed'],
    ].forEach(function (pair) {
      var o = el('option', null, pair[1]);
      o.value = pair[0];
      select.appendChild(o);
    });
    check.addEventListener('change', function () {
      var cur = getItemState(row.id);
      if (check.checked) triggerPop(check);
      setItemState(row.id, {
        classStatus: check.checked ? 'completed' : 'pending',
        date: check.checked && !cur.date ? todayISO() : cur.date,
      });
    });
    select.addEventListener('change', function () {
      var cur = getItemState(row.id);
      setItemState(row.id, {
        classStatus: select.value,
        date: select.value === 'completed' && !cur.date ? todayISO() : cur.date,
      });
    });
    wrap.appendChild(check);
    wrap.appendChild(select);
    statusTd.appendChild(wrap);
    tr.appendChild(statusTd);

    var dateTd = el('td');
    dateTd.setAttribute('data-label', 'Date');
    var dateInput = el('input', 'inline-date');
    dateInput.type = 'date';
    dateInput.setAttribute('aria-label', 'Date watched');
    dateInput.addEventListener('change', function () {
      setItemState(row.id, { date: dateInput.value });
    });
    dateTd.appendChild(dateInput);
    tr.appendChild(dateTd);

    var noteTd = el('td');
    noteTd.setAttribute('data-label', 'Notes');
    var noteBtn = el('button', 'note-btn');
    noteBtn.type = 'button';
    noteBtn.appendChild(createSvgIcon(['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z'], 13));
    var noteSpan = el('span', 'note-btn-text', 'Note');
    noteBtn.appendChild(noteSpan);
    noteBtn.addEventListener('click', function () {
      openNoteDialog(row.id, noteTitle);
    });
    noteTd.appendChild(noteBtn);
    tr.appendChild(noteTd);

    classRowRefs.set(row.id, { tr: tr, statusTd: statusTd, check: check, select: select, dateTd: dateTd, dateInput: dateInput, noteBtn: noteBtn, noteSpan: noteSpan });
    return tr;
  }

  function syncClassRowUI(id) {
    var refs = classRowRefs.get(id);
    if (!refs) return;
    var item = getItemState(id);
    refs.tr.classList.toggle('is-done', item.classStatus === 'completed');
    refs.check.checked = item.classStatus === 'completed';
    refs.select.value = item.classStatus;
    refs.select.dataset.status = item.classStatus;
    refs.statusTd.setAttribute('data-value', item.classStatus);
    refs.dateInput.value = item.date;
    refs.dateTd.setAttribute('data-value', item.date);
    refs.noteBtn.classList.toggle('has-note', Boolean(item.notes));
    refs.noteSpan.textContent = item.notes || 'Note';
  }

  function syncTestRowUI(id) {
    var refs = testRowRefs.get(id);
    if (!refs) return;
    var t = getTestState(id);
    refs.tr.classList.toggle('is-done', t.status === 'appeared');
    refs.check.checked = t.status === 'appeared';
    refs.select.value = t.status;
    refs.select.dataset.status = t.status;
    refs.statusTd.setAttribute('data-value', t.status);
    refs.dateInput.value = t.date;
    refs.dateTd.setAttribute('data-value', t.date);
    refs.scoreInput.value = t.score;
  }

  // Build Tab 2: Revisions & Tests Matrix (Rev 1..4 + Test 1..2; Classes auto-synced from Tab 1)
  function renderRevisionsTab() {
    var tablist = document.getElementById('rev-sub-tablist');
    var panelsWrap = document.getElementById('rev-subject-panels');
    tablist.replaceChildren();
    panelsWrap.replaceChildren();
    revRowRefs.clear();
    revMetaRefs.clear();
    revSubTabBadges.clear();

    DATA.subjects.forEach(function (sub, i) {
      var topics = subjectTopics.get(sub.id) || [];

      var tabBtn = el('button', 'seg-tab sub-tab');
      tabBtn.type = 'button';
      tabBtn.id = 'rev-tab-' + sub.id;
      tabBtn.setAttribute('role', 'tab');
      tabBtn.dataset.subject = sub.id;
      tabBtn.setAttribute('aria-selected', i === 0 ? 'true' : 'false');
      tabBtn.tabIndex = i === 0 ? 0 : -1;
      tabBtn.appendChild(el('span', null, sub.code));
      var badge = el('span', 'sub-tab-pct', '0%');
      tabBtn.appendChild(badge);
      tabBtn.addEventListener('click', function () {
        setRevSubjectTab(sub.id, true, true);
      });
      tablist.appendChild(tabBtn);
      revSubTabBadges.set(sub.id, badge);

      var panel = el('div', 'subject-panel');
      panel.id = 'rev-panel-' + sub.id;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', tabBtn.id);
      panel.hidden = i !== 0;

      var card = el('div', 'table-card');
      var header = el('div', 'table-card-header');
      var top = el('div', 'table-card-row');
      var titleRow = el('div', 'table-title-row');
      titleRow.appendChild(el('span', 'subject-code', sub.code));
      titleRow.appendChild(el('h3', 'table-title', sub.title.split('(')[0].trim()));
      top.appendChild(titleRow);

      var metrics = el('div', 'table-inline-meta');
      var readyMetric = el('span');
      var masteryMetric = el('span');
      metrics.appendChild(readyMetric);
      metrics.appendChild(el('span', 'meta-sep'));
      metrics.appendChild(masteryMetric);
      top.appendChild(metrics);
      header.appendChild(top);

      var bar = createProgressEl(0, 110, 'bar-xs bar-gold');
      bar.setAttribute('aria-label', sub.code + ' progress');
      header.appendChild(bar);
      card.appendChild(header);

      var wrapper = el('div', 'table-wrapper');
      wrapper.tabIndex = 0;
      wrapper.setAttribute('role', 'region');
      wrapper.setAttribute('aria-labelledby', 'rev-cap-' + sub.id);

      var table = el('table', 'tracker-table');
      table.id = 'rev-table-' + sub.id;
      var caption = el('caption', 'sr-only', sub.code + ' Revisions and Tests');
      caption.id = 'rev-cap-' + sub.id;
      table.appendChild(caption);

      var thead = el('thead');
      var headRow = el('tr');
      var cols = [
        { label: '#', type: 'number', cls: 'num', sortable: true },
        { label: 'Chapter', type: 'text', cls: '', sortable: true },
        { label: 'R1', sub: '20%', type: 'number', cls: 'center', sortable: true },
        { label: 'R2', sub: '15%', type: 'number', cls: 'center', sortable: true },
        { label: 'R3', sub: '15%', type: 'number', cls: 'center', sortable: true },
        { label: 'R4', sub: '+10%', type: 'number', cls: 'center', sortable: true },
        { label: 'T1', sub: '10%', type: 'number', cls: 'center', sortable: true },
        { label: 'T2', sub: '10%', type: 'number', cls: 'center', sortable: true },
        { label: '/ 110%', type: 'number', cls: 'num', sortable: true },
      ];
      cols.forEach(function (col) {
        var th = el('th', col.cls || null);
        th.setAttribute('scope', 'col');
        th.dataset.type = col.type;
        var sortBtn = el('button', 'sort-btn');
        sortBtn.type = 'button';
        sortBtn.setAttribute('commandfor', table.id);
        sortBtn.setAttribute('command', '--sort');
        sortBtn.setAttribute('aria-description', 'Sortable');
        var labelSpan = el('span');
        labelSpan.appendChild(document.createTextNode(col.label));
        if (col.sub) labelSpan.appendChild(el('span', 'col-weight-sub', col.sub));
        sortBtn.appendChild(labelSpan);
        sortBtn.appendChild(createSortIcon());
        th.appendChild(sortBtn);
        headRow.appendChild(th);
      });
      thead.appendChild(headRow);
      table.appendChild(thead);

      var tbody = el('tbody');
      topics.forEach(function (topic, idx) {
        var tr = el('tr');
        tr.dataset.topicId = topic.id;
        tr.dataset.search = (topic.name + ' ' + topic.section).toLowerCase();

        tr.appendChild(createCell('#', idx + 1, 'num', idx + 1));

        var nameTd = el('td', 'topic-cell');
        nameTd.setAttribute('data-label', 'Chapter / Topic');
        nameTd.setAttribute('data-value', topic.name);
        nameTd.appendChild(document.createTextNode(topic.name));
        if (topic.tier) {
          var tierTag = el('span', 'tier-mini tier-' + topic.tier.toLowerCase(), topic.tier);
          tierTag.title = 'FR Master Priority Matrix: ' + topic.tier;
          nameTd.appendChild(tierTag);
        }
        if (topic.avgMarks !== null) {
          var isZeroAvg = topic.avgMarks <= 0;
          var avgText = isZeroAvg
            ? '—'
            : (topic.avgMarks === 0.35 ? '0.35m' : topic.avgMarks.toFixed(1) + 'm');
          var avgBadge = el('span', 'avg-marks-badge' + (isZeroAvg ? ' is-zero' : ''), avgText);
          avgBadge.title = isZeroAvg
            ? 'No descriptive marks in analysis window · floor weight 0.5'
            : 'Avg ' + avgText.replace('m', '') + ' marks/attempt · sets revision weight';
          nameTd.appendChild(avgBadge);
        }
        var metaText = (sub.id === 'afm' ? topic.units + 'l' : topic.rows.length + 'c') +
          (topic.seconds > 0 ? ' · ' + Math.round(topic.seconds / 3600) + 'h' : '');
        nameTd.appendChild(el('span', 'topic-submeta', metaText));
        tr.appendChild(nameTd);

        var stageChecks = {};
        var stageTds = {};
        STAGES.slice(1).forEach(function (st) {
          var td = el('td', 'center');
          td.setAttribute('data-label', st.label + ' (' + st.weight + '%)');
          td.setAttribute('data-value', '0');
          var chk = el('input', 'rev-check ' + st.checkClass);
          chk.type = 'checkbox';
          chk.setAttribute('aria-label', topic.name + ' ' + st.label);
          chk.addEventListener('change', function () {
            setRevField(topic.id, st.key, chk.checked, chk);
          });
          td.appendChild(chk);
          tr.appendChild(td);
          stageChecks[st.key] = chk;
          stageTds[st.key] = td;
        });

        var pctTd = el('td', 'row-pct-cell');
        pctTd.setAttribute('data-label', 'Progress (/110%)');
        pctTd.setAttribute('data-value', '0');
        var pctTop = el('div', 'row-pct-top', '0%');
        var pctBar = createProgressEl(0, 110, 'bar-sm');
        pctTd.appendChild(pctTop);
        pctTd.appendChild(pctBar);
        tr.appendChild(pctTd);

        tbody.appendChild(tr);
        revRowRefs.set(topic.id, {
          tr: tr,
          stageChecks: stageChecks,
          stageTds: stageTds,
          pctTd: pctTd,
          pctTop: pctTop,
          pctBar: pctBar,
        });
      });

      table.appendChild(tbody);
      wrapper.appendChild(table);

      var emptyMsg = el('p', 'empty-filter-msg', 'No chapters match the active filters in ' + sub.code + '.');
      emptyMsg.hidden = true;
      wrapper.appendChild(emptyMsg);

      var statusLive = el('div', 'sr-only');
      statusLive.setAttribute('role', 'status');

      wireSortableTable(table, tbody, statusLive);
      card.appendChild(wrapper);
      card.appendChild(statusLive);

      var footer = el('div', 'table-card-footer');
      footer.appendChild(el('span', null, 'Cls 30 · R1 20 · R2 15 · R3 15 · R4 10 · T1 10 · T2 10'));
      var visibleCount = el('span', 'num', '');
      footer.appendChild(visibleCount);
      card.appendChild(footer);

      panel.appendChild(card);
      panelsWrap.appendChild(panel);

      revMetaRefs.set(sub.id, {
        tbody: tbody,
        emptyMsg: emptyMsg,
        readyMetric: readyMetric,
        masteryMetric: masteryMetric,
        bar: bar,
        visibleCount: visibleCount,
      });
    });

    wireArrowKeyTabs(tablist, function (btn) {
      setRevSubjectTab(btn.dataset.subject, true, true);
    });
  }

  // Build Tab 3: Overall (110%) static skeleton cards
  function renderOverallSkeleton() {
    var ringsGrid = document.getElementById('overall-subject-rings');
    ringsGrid.replaceChildren();
    overallRingCardRefs.clear();

    DATA.subjects.forEach(function (sub) {
      var card = el('button', 'ring-subject-card spotlight-card');
      card.type = 'button';
      card.setAttribute('aria-label', 'Open ' + sub.code);
      card.addEventListener('click', function () {
        setRevSubjectTab(sub.id, true, false);
        setMainTab('revisions', true, true);
      });

      var head = el('div', 'ring-card-head');
      head.appendChild(el('span', 'subject-code', sub.code));
      var tierPill = el('span', 'muted-small num', '0h');
      head.appendChild(tierPill);

      var ringWrap = el('div', 'progress-ring-wrapper ring-sm');
      var ring = document.createElement('progress');
      ring.className = 'progress-ring';
      ring.max = MAX_SCALE;
      ring.value = 0;
      ring.setAttribute('aria-label', sub.code + ' readiness');
      var content = el('div', 'progress-ring-content');
      content.setAttribute('aria-hidden', 'true');
      var valSpan = el('span', 'ring-num num', '0%');
      var capSpan = el('span', 'ring-cap', '/ 110%');
      content.appendChild(valSpan);
      content.appendChild(capSpan);
      ringWrap.appendChild(ring);
      ringWrap.appendChild(content);

      var title = el('h4', 'ring-card-title', sub.title.split('(')[0].trim());
      var subText = el('p', 'ring-card-sub', '');

      var miniGrid = el('div', 'mini-stage-grid');
      var miniCells = {};
      STAGES.forEach(function (st) {
        var c = el('div', 'mini-stage-cell');
        var v = el('strong', null, '0%');
        c.appendChild(v);
        c.appendChild(el('span', null, st.short));
        miniGrid.appendChild(c);
        miniCells[st.key] = v;
      });

      card.appendChild(head);
      card.appendChild(ringWrap);
      card.appendChild(title);
      card.appendChild(subText);
      card.appendChild(miniGrid);
      ringsGrid.appendChild(card);

      overallRingCardRefs.set(sub.id, {
        card: card,
        ring: ring,
        valSpan: valSpan,
        tierPill: tierPill,
        subText: subText,
        miniCells: miniCells,
      });
    });

    var barsList = document.getElementById('stage-bars-list');
    barsList.replaceChildren();
    stageBarRefs.clear();
    STAGES.forEach(function (st) {
      var row = el('div', 'stage-bar-row');
      var meta = el('div', 'stage-bar-meta');
      meta.appendChild(el('span', 'stage-bar-name', st.label + ' (' + st.weight + '%)'));
      var right = el('span', 'stage-bar-right');
      meta.appendChild(right);
      var bar = createProgressEl(0, 100, st.barClass);
      bar.setAttribute('aria-label', st.label + ' completion');
      row.appendChild(meta);
      row.appendChild(bar);
      barsList.appendChild(row);
      stageBarRefs.set(st.key, { right: right, bar: bar });
    });
  }

  // Compute all live metrics across Tabs 1, 2, and 3
  function computeStats() {
    var perSubject = {};
    var grandUnitsTotal = 0;
    var grandUnitsDone = 0;
    var grandSecTotal = 0;
    var grandSecDone = 0;
    var grandTopics100 = 0;
    var grandTopics110 = 0;
    var grandTestsDone = 0;
    var grandTestsTotal = 0;
    var frTestsDone = 0;
    var frTestsTotal = 0;

    var combinedStagePts = { classes: 0, r1: 0, r2: 0, r3: 0, r4: 0, t1: 0, t2: 0 };
    var combinedStageRatios = { classes: 0, r1: 0, r2: 0, r3: 0, r4: 0, t1: 0, t2: 0 };
    var combinedStageCounts = {
      classes: { done: 0, total: 0 },
      r1: { done: 0, total: 0 },
      r2: { done: 0, total: 0 },
      r3: { done: 0, total: 0 },
      r4: { done: 0, total: 0 },
      t1: { done: 0, total: 0 },
      t2: { done: 0, total: 0 },
    };

    DATA.subjects.forEach(function (sub) {
      var unitsTotal = 0;
      var unitsDone = 0;
      var secTotal = 0;
      var secDone = 0;
      var rowsTotal = 0;
      var rowsDone = 0;

      sub.rows.forEach(function (row) {
        if (row.kind === 'test') {
          if (sub.id === 'fr') {
            frTestsTotal += 1;
            if (getTestState(row.id).status === 'appeared') frTestsDone += 1;
          }
          return;
        }
        var w = sub.id === 'afm' ? row.lectures : 1;
        rowsTotal += 1;
        unitsTotal += w;
        secTotal += row.seconds || 0;
        if (getItemState(row.id).classStatus === 'completed') {
          rowsDone += 1;
          unitsDone += w;
          secDone += row.seconds || 0;
        }
      });

      var topics = subjectTopics.get(sub.id) || [];
      var counts = { r1: 0, r2: 0, r3: 0, r4: 0, t1: 0, t2: 0 };
      var weightedDone = { r1: 0, r2: 0, r3: 0, r4: 0, t1: 0, t2: 0 };
      var totalWeight = 0;
      var topics100 = 0;
      var topics110 = 0;
      var nextClassTopic = null;
      var nextRevTopic = null;

      topics.forEach(function (topic) {
        var rowDoneCount = 0;
        var rv = getRevState(topic.id);
        var tw = typeof topic.weight === 'number' && topic.weight > 0 ? topic.weight : 1;
        totalWeight += tw;
        topic.rows.forEach(function (r) {
          if (getItemState(r.id).classStatus === 'completed') rowDoneCount += 1;
        });
        var clsRatio = topic.rows.length > 0 ? rowDoneCount / topic.rows.length : 0;
        var isClsDone = rowDoneCount === topic.rows.length && topic.rows.length > 0;
        var score = clsRatio * 30;
        REV_KEYS.forEach(function (k, idx) {
          if (rv[k]) {
            counts[k] += 1;
            weightedDone[k] += tw;
            score += STAGES[idx + 1].weight;
          }
        });
        if (score >= 99.95) topics100 += 1;
        if (score >= 109.95) topics110 += 1;
        if (!nextClassTopic && !isClsDone && topic.rows.length > 0) nextClassTopic = topic;
        if (!nextRevTopic && (!rv.r1 || !rv.r2 || !rv.r3 || !rv.r4 || !rv.t1 || !rv.t2)) {
          nextRevTopic = { topic: topic, rv: rv };
        }

        // Sync Tab 2 row DOM
        var ref = revRowRefs.get(topic.id);
        if (ref) {
          REV_KEYS.forEach(function (k) {
            ref.stageChecks[k].checked = rv[k];
            ref.stageTds[k].setAttribute('data-value', rv[k] ? '1' : '0');
          });

          ref.pctTd.setAttribute('data-value', score.toFixed(1));
          ref.pctTop.textContent = fmtPct110(score);
          ref.pctTop.classList.toggle('is-ready', score >= 99.95 && score < 109.95);
          ref.pctTop.classList.toggle('is-overdrive', score >= 109.95);
          ref.pctBar.value = score;
          ref.pctBar.classList.toggle('bar-success', score >= 99.95 && score < 109.95);
          ref.pctBar.classList.toggle('bar-gold', score >= 109.95);
          ref.tr.classList.toggle('is-done', score >= 99.95 && score < 109.95);
          ref.tr.classList.toggle('is-overdrive-row', score >= 109.95);
          ref.tr.dataset.score = String(score);
          ref.tr.dataset.classesComplete = isClsDone ? '1' : '0';
          ref.tr.dataset.testsDone = rv.t1 && rv.t2 ? '1' : '0';
        }
      });

      var denom = totalWeight > 0 ? totalWeight : 1;
      var stageRatios = {
        classes: unitsTotal > 0 ? unitsDone / unitsTotal : 0,
        r1: weightedDone.r1 / denom,
        r2: weightedDone.r2 / denom,
        r3: weightedDone.r3 / denom,
        r4: weightedDone.r4 / denom,
        t1: weightedDone.t1 / denom,
        t2: weightedDone.t2 / denom,
      };
      var stagePts = {};
      var totalScore = 0;
      STAGES.forEach(function (st) {
        stagePts[st.key] = stageRatios[st.key] * st.weight;
        totalScore += stagePts[st.key];
        combinedStagePts[st.key] += stagePts[st.key];
        combinedStageRatios[st.key] += stageRatios[st.key];
      });

      combinedStageCounts.classes.done += unitsDone;
      combinedStageCounts.classes.total += unitsTotal;
      REV_KEYS.forEach(function (k) {
        combinedStageCounts[k].done += counts[k];
        combinedStageCounts[k].total += topics.length;
      });

      grandUnitsTotal += unitsTotal;
      grandUnitsDone += unitsDone;
      grandSecTotal += secTotal;
      grandSecDone += secDone;
      grandTopics100 += topics100;
      grandTopics110 += topics110;
      grandTestsDone += counts.t1 + counts.t2;
      grandTestsTotal += topics.length * 2;

      perSubject[sub.id] = {
        sub: sub,
        unitsDone: unitsDone,
        unitsTotal: unitsTotal,
        rowsDone: rowsDone,
        rowsTotal: rowsTotal,
        secDone: secDone,
        secTotal: secTotal,
        topicsTotal: topics.length,
        topics100: topics100,
        topics110: topics110,
        stageRatios: stageRatios,
        stagePts: stagePts,
        totalScore: totalScore,
        nextClassTopic: nextClassTopic,
        nextRevTopic: nextRevTopic,
      };
    });

    var subCount = DATA.subjects.length || 1;
    var grandScore = 0;
    STAGES.forEach(function (st) {
      combinedStagePts[st.key] /= subCount;
      combinedStageRatios[st.key] /= subCount;
      grandScore += combinedStagePts[st.key];
    });

    return {
      perSubject: perSubject,
      grandUnitsDone: grandUnitsDone,
      grandUnitsTotal: grandUnitsTotal,
      grandSecDone: grandSecDone,
      grandSecTotal: grandSecTotal,
      grandTopics100: grandTopics100,
      grandTopics110: grandTopics110,
      grandTestsDone: grandTestsDone,
      grandTestsTotal: grandTestsTotal,
      frTestsDone: frTestsDone,
      frTestsTotal: frTestsTotal,
      combinedStagePts: combinedStagePts,
      combinedStageRatios: combinedStageRatios,
      combinedStageCounts: combinedStageCounts,
      grandScore: grandScore,
    };
  }

  function getTierMeta(score) {
    if (score >= 109.95) return { badge: '110% Mastered', title: 'Overdrive Complete', cls: 'is-overdrive' };
    if (score >= 99.95) return { badge: 'Exam Ready', title: '100%+ Unlocked', cls: 'is-ready' };
    if (score >= 70) return { badge: 'Final Stretch', title: 'Overall Readiness', cls: '' };
    if (score >= 35) return { badge: 'Momentum', title: 'Overall Readiness', cls: '' };
    if (score > 0) return { badge: 'In Progress', title: 'Overall Readiness', cls: '' };
    return { badge: 'Starting', title: 'Overall Readiness', cls: '' };
  }

  function animateHeroNumber(targetVal, animate) {
    var elNum = document.getElementById('grand-ring-val');
    if (!elNum) return;
    if (heroCountRaf) cancelAnimationFrame(heroCountRaf);
    var shouldAnimate = animate && !state.motionPaused && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!shouldAnimate || Math.abs(targetVal - lastHeroRenderedVal) < 0.05) {
      lastHeroRenderedVal = targetVal;
      elNum.textContent = fmtPct110(targetVal);
      return;
    }
    var startVal = lastHeroRenderedVal;
    var startTime = performance.now();
    var duration = 560;
    function tick(now) {
      var t = Math.min(1, (now - startTime) / duration);
      var eased = 1 - Math.pow(1 - t, 3);
      var cur = startVal + (targetVal - startVal) * eased;
      elNum.textContent = cur >= 109.95 && t === 1 ? '110%' : cur.toFixed(1) + '%';
      if (t < 1) {
        heroCountRaf = requestAnimationFrame(tick);
      } else {
        lastHeroRenderedVal = targetVal;
        elNum.textContent = fmtPct110(targetVal);
      }
    }
    heroCountRaf = requestAnimationFrame(tick);
  }

  function setRingValue(ringEl, value) {
    ringEl.value = value;
    ringEl.style.setProperty('--ring-val', String(value));
    ringEl.setAttribute('aria-valuetext', fmtPct110(value) + ' of 110%');
    ringEl.classList.toggle('is-ready', value >= 99.95 && value < 109.95);
    ringEl.classList.toggle('is-overdrive', value >= 109.95);
  }

  function formatShortDate(iso) {
    var parts = iso.split('-');
    var months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var m = Number(parts[1]) - 1;
    var d = Number(parts[2]);
    return (months[m] || '') + ' ' + d;
  }

  function recordDailySnapshot(stats) {
    var today = todayISO();
    lastSnapshotDate = today;
    if (!state.history || typeof state.history !== 'object') state.history = {};
    var overallVal = Math.round(Math.max(0, Math.min(MAX_SCALE, stats.grandScore)) * 10) / 10;
    var classesVal = Math.round(Math.max(0, Math.min(100, stats.combinedStageRatios.classes * 100)) * 10) / 10;
    var prev = state.history[today];
    if (prev && prev.overall === overallVal && prev.classes === classesVal) return false;
    state.history[today] = { overall: overallVal, classes: classesVal };
    var keys = Object.keys(state.history).sort();
    while (keys.length > 730) {
      delete state.history[keys.shift()];
    }
    return true;
  }

  function computeProgressSeries(range, stats) {
    var today = todayISO();
    var subTotals = {};
    var byDateBySub = {};
    var dateSet = new Set(Object.keys(state.history || {}));
    dateSet.add(today);

    DATA.subjects.forEach(function (sub) {
      var totalW = 0;
      sub.rows.forEach(function (row) {
        if (row.kind === 'test') return;
        var w = sub.id === 'afm' ? row.lectures : 1;
        totalW += w;
        var st = getItemState(row.id);
        if (st.classStatus === 'completed' && st.date && DATE_RE.test(st.date)) {
          dateSet.add(st.date);
          if (!byDateBySub[st.date]) byDateBySub[st.date] = {};
          byDateBySub[st.date][sub.id] = (byDateBySub[st.date][sub.id] || 0) + w;
        }
      });
      subTotals[sub.id] = totalW || 1;
    });

    var allDates = Array.from(dateSet).sort();
    var running = {};
    DATA.subjects.forEach(function (s) { running[s.id] = 0; });
    var subCount = DATA.subjects.length || 1;

    var full = allDates.map(function (d) {
      var dayMap = byDateBySub[d];
      if (dayMap) {
        Object.keys(dayMap).forEach(function (sid) {
          running[sid] = (running[sid] || 0) + dayMap[sid];
        });
      }
      var sumRatio = 0;
      DATA.subjects.forEach(function (s) {
        sumRatio += Math.min(1, (running[s.id] || 0) / subTotals[s.id]);
      });
      var clsPct = Math.round((sumRatio / subCount) * 1000) / 10;
      var snap = state.history && state.history[d];
      if (d === today) {
        clsPct = Math.round(stats.combinedStageRatios.classes * 1000) / 10;
      } else if (snap && typeof snap.classes === 'number' && !dayMap && clsPct === 0) {
        clsPct = snap.classes;
      }
      return {
        date: d,
        overall: snap && typeof snap.overall === 'number' ? snap.overall : null,
        classes: clsPct,
      };
    });

    if (range === '7' || range === '30') {
      var daysBack = Number(range);
      var cutoffDate = new Date();
      cutoffDate.setHours(0, 0, 0, 0);
      cutoffDate.setDate(cutoffDate.getDate() - (daysBack - 1));
      var cutoffIso = cutoffDate.getFullYear() + '-' +
        String(cutoffDate.getMonth() + 1).padStart(2, '0') + '-' +
        String(cutoffDate.getDate()).padStart(2, '0');
      var filtered = full.filter(function (pt) { return pt.date >= cutoffIso; });
      if (filtered.length > 0) return filtered;
    }
    return full;
  }

  function svgEl(tag, attrs) {
    var n = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) { n.setAttribute(k, String(attrs[k])); });
    }
    return n;
  }

  function renderDailyProgressChart(stats) {
    var svg = document.getElementById('daily-progress-svg');
    var tooltip = document.getElementById('daily-chart-tooltip');
    var wrap = document.getElementById('daily-chart-wrap');
    if (!svg || !tooltip || !wrap) return;

    var legOv = document.getElementById('chart-leg-overall');
    var legCls = document.getElementById('chart-leg-classes');
    if (legOv) legOv.textContent = fmtPct110(stats.grandScore);
    if (legCls) legCls.textContent = fmtPct100(stats.combinedStageRatios.classes * 100);

    var series = computeProgressSeries(chartRange, stats);
    svg.replaceChildren();
    tooltip.hidden = true;

    var W = 920;
    var H = 220;
    var pad = { top: 22, right: 32, bottom: 30, left: 52 };
    var pw = W - pad.left - pad.right;
    var ph = H - pad.top - pad.bottom;

    function xFor(i) {
      if (series.length <= 1) return pad.left + pw / 2;
      return pad.left + (i / (series.length - 1)) * pw;
    }
    function yFor(val) {
      var clamped = Math.max(0, Math.min(MAX_SCALE, val));
      return pad.top + (1 - clamped / MAX_SCALE) * ph;
    }

    // Soft gradient fill beneath Overall %
    var defs = svgEl('defs');
    var grad = svgEl('linearGradient', { id: 'ov-area-grad', x1: '0', y1: '0', x2: '0', y2: '1' });
    grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': 'var(--accent)', 'stop-opacity': '0.24' }));
    grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': 'var(--accent)', 'stop-opacity': '0.0' }));
    defs.appendChild(grad);
    svg.appendChild(defs);

    // Y gridlines (0, 25, 50, 75, 100% target, 110% cap)
    [0, 25, 50, 75, 100].forEach(function (tick) {
      var y = yFor(tick);
      svg.appendChild(svgEl('line', {
        x1: pad.left,
        x2: W - pad.right,
        y1: y,
        y2: y,
        class: tick === 100 ? 'chart-target-line' : 'chart-grid-line',
      }));
      var lbl = svgEl('text', {
        x: pad.left - 8,
        y: y + 4,
        'text-anchor': 'end',
        class: 'chart-axis-label',
      });
      lbl.textContent = tick + '%';
      svg.appendChild(lbl);
    });

    // Classes % line (dashed teal)
    var clsPts = series.map(function (pt, i) { return { x: xFor(i), y: yFor(pt.classes), pt: pt }; });
    if (clsPts.length >= 2) {
      var clsD = clsPts.map(function (p, i) { return (i === 0 ? 'M' : 'L') + p.x.toFixed(1) + ',' + p.y.toFixed(1); }).join(' ');
      svg.appendChild(svgEl('path', { d: clsD, class: 'chart-line-classes' }));
    }

    // Overall % line + area (solid gold)
    var ovPts = [];
    series.forEach(function (pt, i) {
      if (pt.overall !== null) ovPts.push({ x: xFor(i), y: yFor(pt.overall), pt: pt });
    });
    if (ovPts.length >= 2) {
      var ovD = ovPts.map(function (p, i) { return (i === 0 ? 'M' : 'L') + p.x.toFixed(1) + ',' + p.y.toFixed(1); }).join(' ');
      var areaD = ovD + ' L' + ovPts[ovPts.length - 1].x.toFixed(1) + ',' + yFor(0).toFixed(1) +
        ' L' + ovPts[0].x.toFixed(1) + ',' + yFor(0).toFixed(1) + ' Z';
      svg.appendChild(svgEl('path', { d: areaD, fill: 'url(#ov-area-grad)' }));
      svg.appendChild(svgEl('path', { d: ovD, class: 'chart-line-overall' }));
    }

    // Data markers (keep clean when many points)
    var showDots = series.length <= 35;
    if (showDots) {
      clsPts.forEach(function (p) {
        svg.appendChild(svgEl('circle', { cx: p.x.toFixed(1), cy: p.y.toFixed(1), r: 4, class: 'chart-dot-classes' }));
      });
      ovPts.forEach(function (p) {
        svg.appendChild(svgEl('circle', { cx: p.x.toFixed(1), cy: p.y.toFixed(1), r: 4.5, class: 'chart-dot-overall' }));
      });
    }
    if (ovPts.length === 1) {
      var onlyOv = ovPts[0];
      var ovAnchor = onlyOv.x >= W - pad.right - 28 ? 'end' : (onlyOv.x <= pad.left + 28 ? 'start' : 'middle');
      var ovLbl = svgEl('text', { x: onlyOv.x.toFixed(1), y: (onlyOv.y - 10).toFixed(1), 'text-anchor': ovAnchor, class: 'chart-dot-label' });
      ovLbl.textContent = fmtPct110(onlyOv.pt.overall);
      svg.appendChild(ovLbl);
    }
    if (clsPts.length <= 2) {
      clsPts.forEach(function (p) {
        var cAnchor = p.x <= pad.left + 28 ? 'start' : (p.x >= W - pad.right - 28 ? 'end' : 'middle');
        var cX = cAnchor === 'start' ? p.x + 8 : (cAnchor === 'end' ? p.x - 8 : p.x);
        var cLbl = svgEl('text', { x: cX.toFixed(1), y: (p.y - 10).toFixed(1), 'text-anchor': cAnchor, class: 'chart-dot-label' });
        cLbl.textContent = p.pt.classes.toFixed(1) + '%';
        svg.appendChild(cLbl);
      });
    }

    // X-axis date labels (auto-thinned)
    var maxLabels = 9;
    var step = Math.max(1, Math.ceil(series.length / maxLabels));
    series.forEach(function (pt, i) {
      if (i !== 0 && i !== series.length - 1 && i % step !== 0) return;
      var x = xFor(i);
      var lbl = svgEl('text', {
        x: x.toFixed(1),
        y: H - 8,
        'text-anchor': i === 0 && series.length > 1 ? 'start' : (i === series.length - 1 && series.length > 1 ? 'end' : 'middle'),
        class: 'chart-axis-label',
      });
      lbl.textContent = formatShortDate(pt.date);
      svg.appendChild(lbl);
    });

    // Crosshair + interactive hover/focus hit targets
    var crosshair = svgEl('line', { x1: 0, x2: 0, y1: pad.top, y2: pad.top + ph, class: 'chart-crosshair' });
    crosshair.style.display = 'none';
    svg.appendChild(crosshair);

    var hitGroup = svgEl('g');
    var slotW = series.length <= 1 ? pw : pw / (series.length - 1);
    function showTip(idx) {
      var pt = series[idx];
      var x = xFor(idx);
      crosshair.setAttribute('x1', x.toFixed(1));
      crosshair.setAttribute('x2', x.toFixed(1));
      crosshair.style.display = '';

      tooltip.replaceChildren();
      tooltip.appendChild(el('div', 'chart-tt-date', formatShortDate(pt.date) + ' · ' + pt.date));
      var rOv = el('div', 'chart-tt-row');
      rOv.appendChild(el('span', null, 'Overall'));
      rOv.appendChild(el('strong', null, pt.overall !== null ? fmtPct110(pt.overall) : '—'));
      tooltip.appendChild(rOv);
      var rCls = el('div', 'chart-tt-row');
      rCls.appendChild(el('span', null, 'Classes'));
      rCls.appendChild(el('strong', null, pt.classes.toFixed(1) + '%'));
      tooltip.appendChild(rCls);

      tooltip.hidden = false;
      var pctX = x / W;
      if (pctX > 0.65) {
        tooltip.style.insetInlineStart = 'auto';
        tooltip.style.insetInlineEnd = Math.max(12, Math.round((1 - pctX) * wrap.clientWidth) + 14) + 'px';
      } else {
        tooltip.style.insetInlineEnd = 'auto';
        tooltip.style.insetInlineStart = Math.max(12, Math.round(pctX * wrap.clientWidth) + 14) + 'px';
      }
    }
    function hideTip() {
      crosshair.style.display = 'none';
      tooltip.hidden = true;
    }

    series.forEach(function (pt, i) {
      var cx = xFor(i);
      var rx = Math.max(pad.left, cx - slotW / 2);
      var rw = series.length <= 1 ? pw : Math.min(W - pad.right, cx + slotW / 2) - rx;
      var hit = svgEl('rect', {
        x: rx.toFixed(1),
        y: pad.top,
        width: Math.max(8, rw).toFixed(1),
        height: ph,
        class: 'chart-hit-rect',
        tabindex: '0',
        'aria-label': formatShortDate(pt.date) + ': Overall ' + (pt.overall !== null ? fmtPct110(pt.overall) : 'no snapshot') + ', Classes ' + pt.classes.toFixed(1) + '%',
      });
      hit.addEventListener('pointerenter', function () { showTip(i); });
      hit.addEventListener('focus', function () { showTip(i); });
      hit.addEventListener('blur', hideTip);
      hitGroup.appendChild(hit);
    });
    svg.appendChild(hitGroup);
    svg.onpointerleave = hideTip;
  }

  function updateAllViews(animateHero) {
    var stats = computeStats();
    lastOverallStats = stats;
    var snapshotChanged = stateLoaded ? recordDailySnapshot(stats) : false;

    // Header badge + Tab 1 top strip
    document.getElementById('nav-overall-badge').textContent = fmtPct110(stats.grandScore);
    document.getElementById('classes-kpi-done').textContent = stats.grandUnitsDone + '/' + stats.grandUnitsTotal;
    document.getElementById('classes-kpi-hours').textContent = Math.round(stats.grandSecDone / 3600) + 'h';
    document.getElementById('classes-kpi-left').textContent = Math.round(Math.max(0, stats.grandSecTotal - stats.grandSecDone) / 3600) + 'h';

    // Tab 2 sleek 7-stage strip
    var pillsRow = document.getElementById('rev-stage-pills');
    pillsRow.replaceChildren();
    STAGES.forEach(function (st) {
      var pct = stats.combinedStageRatios[st.key] * 100;
      var card = el('div', 'stage-mini-card');
      var top = el('div', 'stage-mini-top');
      top.appendChild(el('span', null, st.short));
      top.appendChild(el('strong', null, fmtPct100(pct)));
      card.appendChild(top);
      card.appendChild(createProgressEl(pct, 100, 'bar-xs ' + st.barClass));
      pillsRow.appendChild(card);
    });

    // Update Tab 1 & Tab 2 subject meta + sub-tab badges
    DATA.subjects.forEach(function (sub) {
      var s = stats.perSubject[sub.id];
      var clsPct = s.unitsTotal > 0 ? (s.unitsDone / s.unitsTotal) * 100 : 0;

      var cBadge = classSubTabBadges.get(sub.id);
      if (cBadge) cBadge.textContent = fmtPct100(clsPct);
      var rBadge = revSubTabBadges.get(sub.id);
      if (rBadge) rBadge.textContent = fmtPct110(s.totalScore);

      var cm = classMetaRefs.get(sub.id);
      if (cm) {
        cm.doneMetric.replaceChildren(el('strong', null, s.unitsDone + '/' + s.unitsTotal));
        cm.hoursMetric.replaceChildren(
          el('strong', null, Math.round(s.secDone / 3600) + 'h / ' + Math.round(s.secTotal / 3600) + 'h')
        );
        cm.readyMetric.replaceChildren(el('strong', null, fmtPct110(s.totalScore) + ' / 110%'));
        cm.bar.value = clsPct;
      }

      var rm = revMetaRefs.get(sub.id);
      if (rm) {
        rm.readyMetric.replaceChildren(el('strong', null, fmtPct110(s.totalScore) + ' / 110%'));
        rm.masteryMetric.replaceChildren(el('strong', null, s.topics100 + '/' + s.topicsTotal + ' ready'));
        rm.bar.value = s.totalScore;
        rm.bar.classList.toggle('bar-success', s.totalScore >= 99.95 && s.totalScore < 109.95);
        rm.bar.classList.toggle('bar-gold', s.totalScore >= 109.95);
      }

      // Tab 3 Subject Ring Card
      var cardRef = overallRingCardRefs.get(sub.id);
      if (cardRef) {
        setRingValue(cardRef.ring, s.totalScore);
        cardRef.card.classList.toggle('is-ready', s.totalScore >= 99.95 && s.totalScore < 109.95);
        cardRef.card.classList.toggle('is-overdrive', s.totalScore >= 109.95);
        cardRef.valSpan.textContent = fmtPct110(s.totalScore);
        cardRef.tierPill.textContent = Math.round(s.secDone / 3600) + 'h / ' + Math.round(s.secTotal / 3600) + 'h';
        cardRef.subText.textContent = s.unitsDone + '/' + s.unitsTotal + ' · ' + s.topics110 + '/' + s.topicsTotal + ' @110%';
        STAGES.forEach(function (st) {
          cardRef.miniCells[st.key].textContent = fmtPct100(s.stageRatios[st.key] * 100);
        });
      }
    });

    // Tab 3 Grand Hero
    var grandRing = document.getElementById('grand-ring');
    setRingValue(grandRing, stats.grandScore);
    animateHeroNumber(stats.grandScore, Boolean(animateHero));

    var tier = getTierMeta(stats.grandScore);
    var tierBadge = document.getElementById('grand-tier-badge');
    tierBadge.textContent = tier.badge;
    tierBadge.className = 'tier-badge' + (tier.cls ? ' ' + tier.cls : '');
    document.getElementById('grand-hero-title').textContent = tier.title;

    var mBar = document.getElementById('grand-milestone-bar');
    mBar.value = stats.grandScore;
    mBar.classList.toggle('bar-success', stats.grandScore >= 99.95 && stats.grandScore < 109.95);
    mBar.classList.toggle('bar-gold', stats.grandScore >= 109.95);
    document.getElementById('grand-milestone-label').textContent = stats.grandScore.toFixed(1) + ' / 110';

    document.getElementById('ov-hours-watched').textContent = formatHoursMinutes(stats.grandSecDone);
    document.getElementById('ov-hours-total').textContent = '/ ' + formatHoursMinutes(stats.grandSecTotal);
    document.getElementById('ov-hours-left').textContent = formatHoursMinutes(Math.max(0, stats.grandSecTotal - stats.grandSecDone));
    document.getElementById('ov-lectures-done').textContent = stats.grandUnitsDone + ' / ' + stats.grandUnitsTotal + ' lecs';
    document.getElementById('ov-chapters-110').textContent = stats.grandTopics110 + ' / ' + totalTopicsCount;
    document.getElementById('ov-chapters-100').textContent = stats.grandTopics100 + ' ready';
    document.getElementById('ov-tests-done').textContent = stats.grandTestsDone + ' / ' + stats.grandTestsTotal;
    document.getElementById('ov-fr-tests').textContent = 'FR: ' + stats.frTestsDone + ' / ' + stats.frTestsTotal;

    // Tab 3 7-Stage Bars
    STAGES.forEach(function (st) {
      var ref = stageBarRefs.get(st.key);
      if (!ref) return;
      var pct = stats.combinedStageRatios[st.key] * 100;
      var pts = stats.combinedStagePts[st.key];
      var cnt = stats.combinedStageCounts[st.key];
      ref.bar.value = pct;
      ref.right.replaceChildren(
        document.createTextNode(cnt.done + '/' + cnt.total + ' · ' + fmtPct100(pct) + ' · '),
        el('strong', null, pts.toFixed(1) + ' / ' + st.weight + ' pts')
      );
    });

    // Tab 3 Up Next Focus Queue
    var nextList = document.getElementById('next-focus-list');
    nextList.replaceChildren();
    DATA.subjects.forEach(function (sub) {
      var s = stats.perSubject[sub.id];
      var item = el('div', 'focus-item');
      var info = el('div', 'focus-item-info');
      var btn = el('button', 'ui-btn ui-btn-ghost', 'Open');
      btn.type = 'button';

      if (s.nextClassTopic) {
        info.appendChild(el('p', 'focus-item-title', sub.code + ' · ' + s.nextClassTopic.name));
        info.appendChild(el('p', 'focus-item-sub', s.nextClassTopic.manual ? 'Classes · Self-study' : 'Classes · ' + formatHoursMinutes(s.nextClassTopic.seconds)));
        btn.addEventListener('click', function () {
          if (s.nextClassTopic.manual) {
            setRevSubjectTab(sub.id, true, false);
            setMainTab('revisions', true, true);
          } else {
            setClassSubjectTab(sub.id, true, false);
            setMainTab('classes', true, true);
          }
        });
      } else if (s.nextRevTopic) {
        var missingStage = STAGES.slice(1).find(function (st) {
          return !s.nextRevTopic.rv[st.key];
        });
        info.appendChild(el('p', 'focus-item-title', sub.code + ' · ' + s.nextRevTopic.topic.name));
        info.appendChild(el('p', 'focus-item-sub', missingStage ? missingStage.label : 'Review'));
        btn.addEventListener('click', function () {
          setRevSubjectTab(sub.id, true, false);
          setMainTab('revisions', true, true);
        });
      } else {
        info.appendChild(el('p', 'focus-item-title', sub.code + ' · Done'));
        info.appendChild(el('p', 'focus-item-sub', '110%'));
        btn.textContent = 'View';
        btn.addEventListener('click', function () {
          setRevSubjectTab(sub.id, true, false);
          setMainTab('revisions', true, true);
        });
      }
      item.appendChild(info);
      item.appendChild(btn);
      nextList.appendChild(item);
    });

    // Tab 3 Subject x Stage Matrix Table
    var matrixBody = document.getElementById('overall-matrix-tbody');
    matrixBody.replaceChildren();
    DATA.subjects.forEach(function (sub) {
      var s = stats.perSubject[sub.id];
      var tr = el('tr');
      var subCell = el('td', 'topic-cell');
      subCell.setAttribute('data-label', 'Subject');
      subCell.appendChild(el('span', 'subject-code', sub.code));
      subCell.appendChild(document.createTextNode(' ' + sub.title.split('(')[0].trim()));
      tr.appendChild(subCell);
      STAGES.forEach(function (st) {
        tr.appendChild(createCell(st.label, s.stagePts[st.key].toFixed(1) + '%', 'num'));
      });
      var totTd = createCell('/ 110%', fmtPct110(s.totalScore), 'num');
      tr.appendChild(totTd);
      matrixBody.appendChild(tr);
    });
    var combRow = el('tr', 'combined-row');
    combRow.appendChild(createCell('Subject', 'Combined', 'topic-cell'));
    STAGES.forEach(function (st) {
      combRow.appendChild(createCell(st.label, stats.combinedStagePts[st.key].toFixed(1) + '%', 'num'));
    });
    combRow.appendChild(createCell('/ 110%', fmtPct110(stats.grandScore), 'num'));
    matrixBody.appendChild(combRow);

    applyClassFilters();
    applyRevFilters();
    renderDailyProgressChart(stats);
    if (snapshotChanged) scheduleSave();
  }

  function completeNextLectures(subId, count) {
    var meta = classMetaRefs.get(subId);
    if (!meta) return;
    var today = todayISO();
    var marked = 0;
    var rows = meta.tbody.rows;
    for (var i = 0; i < rows.length && marked < count; i += 1) {
      var tr = rows[i];
      if (tr.dataset.kind !== 'lecture') continue;
      if (tr.classList.contains('is-hidden-row')) continue;
      var rowId = tr.dataset.rowId;
      var cur = getItemState(rowId);
      if (cur.classStatus === 'completed') continue;
      setItemState(
        rowId,
        {
          classStatus: 'completed',
          date: !cur.date ? today : cur.date,
        },
        true
      );
      var ref = classRowRefs.get(rowId);
      if (ref && ref.check) triggerPop(ref.check);
      marked += 1;
    }
    if (marked > 0) {
      updateAllViews();
      scheduleSave();
    }
  }

  function applyClassFilters() {
    var q = classesSearch.trim().toLowerCase();
    DATA.subjects.forEach(function (sub) {
      var meta = classMetaRefs.get(sub.id);
      if (!meta) return;
      var visible = 0;
      var pendingVisible = 0;
      var total = meta.tbody.rows.length;
      Array.prototype.forEach.call(meta.tbody.rows, function (tr) {
        var rowId = tr.dataset.rowId;
        var kind = tr.dataset.kind;
        var note = kind === 'lecture' ? (getItemState(rowId).notes || '').toLowerCase() : '';
        var hay = (tr.dataset.search || '') + ' ' + note;
        var ok = true;
        if (q && hay.indexOf(q) === -1) ok = false;
        if (ok && sub.id === 'audit' && auditSectionFilter !== 'all' && tr.dataset.auditSection !== auditSectionFilter) {
          ok = false;
        }
        if (ok && classesStatusFilter !== 'all') {
          if (kind === 'test') {
            var tst = getTestState(rowId).status;
            ok = (classesStatusFilter === 'completed' && tst === 'appeared') || (classesStatusFilter === 'pending' && tst === 'pending');
          } else {
            ok = getItemState(rowId).classStatus === classesStatusFilter;
          }
        }
        tr.classList.toggle('is-hidden-row', !ok);
        if (ok) {
          visible += 1;
          if (kind === 'lecture' && getItemState(rowId).classStatus !== 'completed') {
            pendingVisible += 1;
          }
        }
      });
      meta.emptyMsg.hidden = visible > 0;
      meta.visibleCount.textContent = visible + ' / ' + total;
      if (meta.quickBtns) {
        meta.quickBtns.forEach(function (btn) {
          var n = Number(btn.dataset.count);
          var actual = Math.min(n, pendingVisible);
          var unitWord = sub.id === 'afm'
            ? (actual === 1 ? 'topic row' : 'topic rows')
            : (actual === 1 ? 'lecture' : 'lectures');
          btn.disabled = pendingVisible === 0;
          btn.title = pendingVisible === 0
            ? 'No uncompleted ' + sub.code + (sub.id === 'afm' ? ' rows' : ' lectures') + ' in view'
            : 'Mark next ' + actual + ' ' + sub.code + ' ' + unitWord + ' completed';
        });
      }
    });
  }

  function applyRevFilters() {
    var q = revSearch.trim().toLowerCase();
    DATA.subjects.forEach(function (sub) {
      var meta = revMetaRefs.get(sub.id);
      if (!meta) return;
      var visible = 0;
      var total = meta.tbody.rows.length;
      Array.prototype.forEach.call(meta.tbody.rows, function (tr) {
        var hay = tr.dataset.search || '';
        var score = Number(tr.dataset.score || '0');
        var ok = true;
        if (q && hay.indexOf(q) === -1) ok = false;
        if (ok && revStatusFilter === 'incomplete') ok = score < 99.95;
        else if (ok && revStatusFilter === 'ready') ok = score >= 99.95;
        else if (ok && revStatusFilter === 'overdrive') ok = score >= 109.95;
        else if (ok && revStatusFilter === 'missing-classes') ok = tr.dataset.classesComplete !== '1';
        else if (ok && revStatusFilter === 'missing-tests') ok = tr.dataset.testsDone !== '1';
        tr.classList.toggle('is-hidden-row', !ok);
        if (ok) visible += 1;
      });
      meta.emptyMsg.hidden = visible > 0;
      meta.visibleCount.textContent = visible + ' / ' + total;
    });
  }

  function wireSortableTable(table, tbody, statusLive) {
    function sortBy(button) {
      var th = button.closest('th');
      if (!th) return;
      var direction = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
      var headers = table.tHead.rows[0].cells;
      for (var i = 0; i < headers.length; i += 1) headers[i].removeAttribute('aria-sort');
      th.setAttribute('aria-sort', direction);

      var colIndex = th.cellIndex;
      var type = th.dataset.type || 'text';
      var factor = direction === 'ascending' ? 1 : -1;

      var rows = Array.prototype.slice.call(tbody.rows);
      var keyed = rows.map(function (row) {
        var cell = row.cells[colIndex];
        var raw = cell.hasAttribute('data-value') ? cell.getAttribute('data-value') : cell.textContent.trim();
        return { row: row, val: type === 'number' ? Number(raw) : String(raw) };
      });
      keyed.sort(function (a, b) {
        if (type === 'number') {
          var na = Number.isNaN(a.val) ? -Infinity : a.val;
          var nb = Number.isNaN(b.val) ? -Infinity : b.val;
          return factor * (na - nb);
        }
        return factor * collator.compare(a.val, b.val);
      });
      var canMoveBefore = typeof tbody.moveBefore === 'function';
      keyed.forEach(function (item) {
        if (canMoveBefore) tbody.moveBefore(item.row, null);
        else tbody.appendChild(item.row);
      });
      statusLive.textContent = 'Sorted by ' + button.textContent.trim() + ', ' + direction + ', ' + keyed.length + ' rows';
    }

    table.addEventListener('command', function (event) {
      if (event.command === '--sort' && event.source) sortBy(event.source);
    });
    if (!('commandForElement' in HTMLButtonElement.prototype)) {
      table.tHead.querySelectorAll('button[command="--sort"]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          sortBy(btn);
        });
      });
    }
  }

  function openNoteDialog(rowId, titleLabel) {
    var dialog = document.getElementById('note-dialog');
    var cur = getItemState(rowId);
    activeNoteTarget = rowId;
    document.getElementById('note-dialog-subtitle').textContent = titleLabel;
    document.getElementById('note-textarea').value = cur.notes;
    document.getElementById('note-char-count').textContent = cur.notes.length + ' / 500';
    dialog.showModal();
  }

  function wireDialogs() {
    var noteDialog = document.getElementById('note-dialog');
    var noteTextarea = document.getElementById('note-textarea');
    var noteCounter = document.getElementById('note-char-count');
    noteTextarea.addEventListener('input', function () {
      noteCounter.textContent = noteTextarea.value.length + ' / 500';
    });
    document.getElementById('note-dialog-close').addEventListener('click', function () {
      noteDialog.returnValue = 'cancel';
      noteDialog.close();
    });
    noteDialog.addEventListener('close', function () {
      if (noteDialog.returnValue === 'save' && activeNoteTarget) {
        setItemState(activeNoteTarget, { notes: noteTextarea.value.trim() });
      }
      activeNoteTarget = null;
      noteDialog.returnValue = '';
    });

    var dataDialog = document.getElementById('data-dialog');
    var importFeedback = document.getElementById('import-feedback');
    var resetConfirmRow = document.getElementById('reset-confirm-row');

    document.getElementById('open-data-dialog-btn').addEventListener('click', function () {
      importFeedback.textContent = '';
      resetConfirmRow.hidden = true;
      dataDialog.showModal();
    });
    document.getElementById('data-dialog-close').addEventListener('click', function () {
      dataDialog.close();
    });
    dataDialog.addEventListener('close', function () {
      resetConfirmRow.hidden = true;
      dataDialog.returnValue = '';
    });

    document.getElementById('export-json-btn').addEventListener('click', async function () {
      var filename = 'ca-final-tracker-backup-' + todayISO() + '.json';
      var jsonStr = JSON.stringify(state, null, 2);
      if (window.pywebview && window.pywebview.api && typeof window.pywebview.api.export_json === 'function') {
        try {
          var res = await window.pywebview.api.export_json(jsonStr, filename);
          importFeedback.textContent = res && res.ok
            ? 'Backup exported to ' + res.filename + '.'
            : res && res.cancelled
            ? 'Export cancelled.'
            : (res && res.error) || 'Export failed.';
          return;
        } catch (_) {
          // Fallback to blob download
        }
      }
      var blob = new Blob([jsonStr], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      importFeedback.textContent = 'Backup exported successfully.';
    });

    document.getElementById('import-json-input').addEventListener('change', async function (evt) {
      var file = evt.target.files && evt.target.files[0];
      evt.target.value = '';
      if (!file) return;
      if (file.size > 2 * 1024 * 1024) {
        importFeedback.textContent = 'File too large (max 2 MB).';
        return;
      }
      try {
        var parsed = JSON.parse(await file.text());
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          importFeedback.textContent = 'Invalid backup format.';
          return;
        }
        state = sanitizeState(parsed);
        applyTheme(state.theme, false);
        applyMotion(state.motionPaused, false);
        var remarksEl = document.getElementById('exam-remarks-input');
        if (remarksEl) remarksEl.value = state.examRemarks || '';
        setMainTab(state.activeMainTab, false, false);
        setClassSubjectTab(state.activeClassSubject, false, false);
        setRevSubjectTab(state.activeRevSubject, false, false);
        classRowRefs.forEach(function (_, id) { syncClassRowUI(id); });
        testRowRefs.forEach(function (_, id) { syncTestRowUI(id); });
        updateAllViews(true);
        scheduleSave();
        importFeedback.textContent = 'Backup imported and saved.';
      } catch (_) {
        importFeedback.textContent = 'Could not read JSON file.';
      }
    });

    document.getElementById('confirm-reset-btn').addEventListener('click', function () {
      resetConfirmRow.hidden = false;
    });
    document.getElementById('cancel-reset-btn').addEventListener('click', function () {
      resetConfirmRow.hidden = true;
    });
    document.getElementById('execute-reset-btn').addEventListener('click', function () {
      var target = document.getElementById('reset-target-select').value;
      if (target === 'all') {
        state.items = {};
        state.tests = {};
        state.revisions = {};
        state.history = {};
        state.randomizer = {
          activeSubject: 'fr',
          mcqMode: 'individual',
          sourceFilter: 'all',
          noRepeat: true,
          mcqAttempts: {},
          descAttempts: {},
          usedMcqs: [],
          usedCases: [],
          usedDesc: [],
          streakDates: [],
          history: [],
          lastDraw: null,
        };
      } else {
        var sub = DATA.subjects.find(function (s) { return s.id === target; });
        if (sub) {
          sub.rows.forEach(function (r) {
            delete state.items[r.id];
            delete state.tests[r.id];
          });
        }
        (subjectTopics.get(target) || []).forEach(function (t) {
          delete state.revisions[t.id];
        });
      }
      classRowRefs.forEach(function (_, id) { syncClassRowUI(id); });
      testRowRefs.forEach(function (_, id) { syncTestRowUI(id); });
      updateAllViews(false);
      if (typeof window.CA_SHIELD_REFRESH === 'function') window.CA_SHIELD_REFRESH();
      scheduleSave();
      resetConfirmRow.hidden = true;
      importFeedback.textContent = 'Reset completed for: ' + target.toUpperCase();
    });
  }

  function wireCursorGlow() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (window.matchMedia('(pointer: coarse)').matches) return;

    var rafId = 0;
    var lastEvent = null;
    document.addEventListener(
      'pointermove',
      function (e) {
        if (state.motionPaused || !e.target) return;
        lastEvent = e;
        if (rafId) return;
        rafId = requestAnimationFrame(function () {
          rafId = 0;
          var ev = lastEvent;
          if (!ev || !ev.target) return;
          var card = ev.target.closest('.spotlight-card');
          if (!card) return;
          var r = card.getBoundingClientRect();
          card.style.setProperty('--mx', (ev.clientX - r.left) + 'px');
          card.style.setProperty('--my', (ev.clientY - r.top) + 'px');
        });
      },
      { passive: true }
    );
  }

  function updateCountdownUI() {
    var now = Date.now();
    var diffSec = Math.max(0, Math.floor((EXAM_TARGET_MS - now) / 1000));
    var days = Math.floor(diffSec / 86400);
    var hrs = Math.floor((diffSec % 86400) / 3600);
    var mins = Math.floor((diffSec % 3600) / 60);
    var secs = diffSec % 60;

    var elDays = document.getElementById('cd-days');
    var elHrs = document.getElementById('cd-hours');
    var elMins = document.getElementById('cd-mins');
    var elSecs = document.getElementById('cd-secs');
    var pillText = document.getElementById('nav-countdown-text');

    if (elDays) elDays.textContent = String(days);
    if (elHrs) elHrs.textContent = String(hrs).padStart(2, '0');
    if (elMins) elMins.textContent = String(mins).padStart(2, '0');
    if (elSecs) elSecs.textContent = String(secs).padStart(2, '0');
    if (pillText) pillText.textContent = diffSec === 0 ? 'Exam Day' : days + 'd left';

    // If app stayed open past midnight, automatically record the new day's snapshot
    if (stateLoaded && todayISO() !== lastSnapshotDate) {
      updateAllViews(false);
    }
  }

  function startCountdown() {
    updateCountdownUI();
    if (countdownInterval) clearTimeout(countdownInterval);
    function tick() {
      updateCountdownUI();
      var msToNextSec = 1000 - (Date.now() % 1000) + 10;
      countdownInterval = setTimeout(tick, msToNextSec);
    }
    countdownInterval = setTimeout(tick, 1000 - (Date.now() % 1000) + 10);
  }

  function wireCountdownSync() {
    function resync() {
      startCountdown();
    }
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) resync();
    });
    window.addEventListener('focus', resync);
    window.addEventListener('pageshow', resync);
  }

  function docEl(doc, tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function heatClassFor(val, thresholds) {
    if (val <= 0) return 'zero';
    for (var i = 0; i < thresholds.length; i += 1) {
      if (val <= thresholds[i]) return 'heat heat-' + (i + 1);
    }
    return 'heat heat-5';
  }

  function openBrowserPrintTab(title, cssFile, buildBodyFn) {
    var win = window.open('', '_blank');
    if (!win) return false;
    var doc = win.document;
    doc.head.replaceChildren();
    doc.title = title;
    ['./fonts.css', cssFile].forEach(function (rel) {
      var link = doc.createElement('link');
      link.rel = 'stylesheet';
      link.href = new URL(rel, window.location.href).href;
      doc.head.appendChild(link);
    });
    doc.body.replaceChildren();
    buildBodyFn(doc);
    var triggerPrint = function () { setTimeout(function () { win.focus(); win.print(); }, 250); };
    if (doc.fonts && doc.fonts.ready) {
      doc.fonts.ready.then(triggerPrint, triggerPrint);
    } else {
      win.addEventListener('load', triggerPrint, { once: true });
    }
    return true;
  }

  function buildBrowserWeightagePrint(doc) {
    var sheets = DATA.weightageSheets;
    if (!sheets) return;
    var genStr = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    function makeLegend() {
      var wrap = docEl(doc, 'div', 'w-legend');
      wrap.appendChild(docEl(doc, 'span', null, 'Marks intensity:'));
      [['Low', 'sw-1'], ['Mod', 'sw-2'], ['High', 'sw-3'], ['Very High', 'sw-4'], ['Peak', 'sw-5']].forEach(function (p) {
        var sw = docEl(doc, 'span', 'w-swatch');
        sw.appendChild(docEl(doc, 'i', p[1]));
        sw.appendChild(doc.createTextNode(p[0]));
        wrap.appendChild(sw);
      });
      wrap.appendChild(docEl(doc, 'span', null, '· "–" = not asked'));
      return wrap;
    }
    function makeHeader(eyebrow, title, sub, pageLabel) {
      var h = docEl(doc, 'header', 'w-head');
      var left = docEl(doc, 'div');
      left.appendChild(docEl(doc, 'span', 'w-eyebrow', eyebrow));
      left.appendChild(docEl(doc, 'h1', 'w-title', title));
      left.appendChild(docEl(doc, 'p', 'w-sub', sub));
      var right = docEl(doc, 'div', 'w-page-tag');
      right.appendChild(docEl(doc, 'strong', null, pageLabel));
      right.appendChild(docEl(doc, 'span', null, genStr));
      h.appendChild(left);
      h.appendChild(right);
      return h;
    }
    function makeFooter(note) {
      var f = docEl(doc, 'footer', 'w-footer');
      f.appendChild(docEl(doc, 'span', null, note));
      f.appendChild(docEl(doc, 'span', null, 'CA Final Crack it !!'));
      return f;
    }

    // Page 1: FR
    var fr = sheets.fr;
    var p1 = docEl(doc, 'section', 'w-page');
    p1.appendChild(makeHeader('Paper 1 · FR', fr.title, fr.subtitle, 'Page 1 of 3'));
    var t1 = docEl(doc, 'table', 'w-table is-compact');
    var h1 = docEl(doc, 'tr');
    h1.appendChild(docEl(doc, 'th', null, 'Ind AS / Topic'));
    fr.attempts.forEach(function (a) { h1.appendChild(docEl(doc, 'th', 'num', a)); });
    h1.appendChild(docEl(doc, 'th', 'num avg-col', 'Avg'));
    h1.appendChild(docEl(doc, 'th', null, 'Notes'));
    var th1 = docEl(doc, 'thead'); th1.appendChild(h1); t1.appendChild(th1);
    var tb1 = docEl(doc, 'tbody');
    var lastGrp = null;
    fr.rows.forEach(function (r) {
      if (r.group !== lastGrp) {
        var gr = docEl(doc, 'tr', 'grp-row ' + (r.group === 'Priority B' ? 'grp-b' : r.group === 'Priority C' ? 'grp-c' : ''));
        var gtd = docEl(doc, 'td', null, r.group); gtd.colSpan = 10; gr.appendChild(gtd); tb1.appendChild(gr);
        lastGrp = r.group;
      }
      var tr = docEl(doc, 'tr');
      tr.appendChild(docEl(doc, 'td', 'topic-col', r.topic));
      r.marks.forEach(function (m) { tr.appendChild(docEl(doc, 'td', 'num ' + heatClassFor(m, [5, 8, 10, 14]), m > 0 ? String(m) : '–')); });
      tr.appendChild(docEl(doc, 'td', 'num avg-cell', String(r.avg)));
      tr.appendChild(docEl(doc, 'td', 'note-col', r.note || ''));
      tb1.appendChild(tr);
    });
    t1.appendChild(tb1);
    var tf1 = docEl(doc, 'tfoot'); var ftr1 = docEl(doc, 'tr');
    ftr1.appendChild(docEl(doc, 'td', null, 'Total Descriptive Marks'));
    fr.totals.forEach(function (x) { ftr1.appendChild(docEl(doc, 'td', 'num', String(x))); });
    ftr1.appendChild(docEl(doc, 'td', 'num avg-total', String(fr.totalAvg)));
    ftr1.appendChild(docEl(doc, 'td', null, '+30M MCQ'));
    tf1.appendChild(ftr1); t1.appendChild(tf1);
    p1.appendChild(t1); p1.appendChild(makeLegend()); p1.appendChild(makeFooter(fr.footnote));
    doc.body.appendChild(p1);

    // Page 2: AFM
    var afm = sheets.afm;
    var p2 = docEl(doc, 'section', 'w-page');
    p2.appendChild(makeHeader('Paper 2 · AFM', afm.title, afm.subtitle, 'Page 2 of 3'));
    var t2 = docEl(doc, 'table', 'w-table is-spacious');
    var h2 = docEl(doc, 'tr');
    h2.appendChild(docEl(doc, 'th', 'num', '#'));
    h2.appendChild(docEl(doc, 'th', null, 'Chapter'));
    afm.attempts.forEach(function (a, idx) { h2.appendChild(docEl(doc, 'th', 'num' + (idx >= afm.refStartIdx ? ' ref-col' : ''), a)); });
    h2.appendChild(docEl(doc, 'th', 'num', 'L-6 Tot'));
    h2.appendChild(docEl(doc, 'th', 'num avg-col', 'L-6 Avg'));
    h2.appendChild(docEl(doc, 'th', 'num', 'App /6'));
    var th2 = docEl(doc, 'thead'); th2.appendChild(h2); t2.appendChild(th2);
    var tb2 = docEl(doc, 'tbody');
    afm.rows.forEach(function (r, idx) {
      var tr = docEl(doc, 'tr');
      tr.appendChild(docEl(doc, 'td', 'num', String(idx + 1)));
      tr.appendChild(docEl(doc, 'td', 'topic-col', r.topic));
      r.marks.forEach(function (m, ci) {
        var cls = ci >= afm.refStartIdx ? 'num ref-cell' : 'num ' + heatClassFor(m, [4, 8, 12, 16]);
        tr.appendChild(docEl(doc, 'td', cls, m > 0 ? String(m) : '–'));
      });
      tr.appendChild(docEl(doc, 'td', 'num', String(r.l6Total)));
      tr.appendChild(docEl(doc, 'td', 'num avg-cell', String(r.l6Avg)));
      tr.appendChild(docEl(doc, 'td', 'num', String(r.apps)));
      tb2.appendChild(tr);
    });
    t2.appendChild(tb2);
    var tf2 = docEl(doc, 'tfoot'); var ftr2 = docEl(doc, 'tr');
    var c2 = docEl(doc, 'td', null, 'Grand Total'); c2.colSpan = 2; ftr2.appendChild(c2);
    afm.totals.forEach(function (x) { ftr2.appendChild(docEl(doc, 'td', 'num', String(x))); });
    ftr2.appendChild(docEl(doc, 'td', 'num', String(afm.totalL6)));
    ftr2.appendChild(docEl(doc, 'td', 'num avg-total', '—'));
    ftr2.appendChild(docEl(doc, 'td', 'num', '—'));
    tf2.appendChild(ftr2); t2.appendChild(tf2);
    p2.appendChild(t2); p2.appendChild(makeLegend()); p2.appendChild(makeFooter(afm.footnote));
    doc.body.appendChild(p2);

    // Page 3: Audit
    var aud = sheets.audit;
    var p3 = docEl(doc, 'section', 'w-page');
    p3.appendChild(makeHeader('Paper 3 · Audit', aud.title, aud.subtitle, 'Page 3 of 3'));
    var t3 = docEl(doc, 'table', 'w-table is-spacious');
    var h3 = docEl(doc, 'tr');
    h3.appendChild(docEl(doc, 'th', 'num', '#'));
    h3.appendChild(docEl(doc, 'th', null, 'Topic'));
    aud.attempts.forEach(function (a, idx) { h3.appendChild(docEl(doc, 'th', 'num' + (idx >= aud.refStartIdx ? ' ref-col' : ''), a)); });
    h3.appendChild(docEl(doc, 'th', 'num avg-col', 'Avg (6)'));
    var th3 = docEl(doc, 'thead'); th3.appendChild(h3); t3.appendChild(th3);
    var tb3 = docEl(doc, 'tbody');
    aud.rows.forEach(function (r, idx) {
      var tr = docEl(doc, 'tr');
      tr.appendChild(docEl(doc, 'td', 'num', String(idx + 1)));
      tr.appendChild(docEl(doc, 'td', 'topic-col', r.topic));
      r.marks.forEach(function (m, ci) {
        var cls = ci >= aud.refStartIdx ? 'num ref-cell' : 'num ' + heatClassFor(m, [4, 7, 14, 25]);
        tr.appendChild(docEl(doc, 'td', cls, m > 0 ? String(m) : '–'));
      });
      tr.appendChild(docEl(doc, 'td', 'num avg-cell', String(r.avg6)));
      tb3.appendChild(tr);
    });
    t3.appendChild(tb3);
    var tf3 = docEl(doc, 'tfoot'); var ftr3 = docEl(doc, 'tr');
    var c3 = docEl(doc, 'td', null, 'Total Weightage'); c3.colSpan = 2; ftr3.appendChild(c3);
    aud.totals.forEach(function (x) { ftr3.appendChild(docEl(doc, 'td', 'num', String(x))); });
    ftr3.appendChild(docEl(doc, 'td', 'num avg-total', String(aud.totalAvg)));
    tf3.appendChild(ftr3); t3.appendChild(tf3);
    p3.appendChild(t3); p3.appendChild(makeLegend()); p3.appendChild(makeFooter(aud.footnote));
    doc.body.appendChild(p3);
  }

  function buildBrowserProgressPrint(doc) {
    var stats = computeStats();
    var p = docEl(doc, 'div', 'page');
    var hdr = docEl(doc, 'header', 'report-header');
    var bl = docEl(doc, 'div');
    bl.appendChild(docEl(doc, 'h1', 'brand-title', 'CA Final Crack it !!'));
    bl.appendChild(docEl(doc, 'p', 'brand-sub', 'Progress Report · FR · AFM · Audit · DT · IDT'));
    var rm = docEl(doc, 'div', 'report-meta');
    rm.appendChild(docEl(doc, 'strong', null, fmtPct110(stats.grandScore) + ' / 110%'));
    rm.appendChild(docEl(doc, 'span', null, new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })));
    hdr.appendChild(bl); hdr.appendChild(rm); p.appendChild(hdr);
    if (state.examRemarks) {
      var rk = docEl(doc, 'section', 'section-card');
      var rkh = docEl(doc, 'div', 'section-head');
      rkh.appendChild(docEl(doc, 'h2', null, 'Remarks / Goal'));
      rk.appendChild(rkh);
      var rkp = docEl(doc, 'p', 'cd-remarks-text', state.examRemarks);
      rkp.style.padding = '8px 12px';
      rk.appendChild(rkp);
      p.appendChild(rk);
    }
    var mx = docEl(doc, 'section', 'section-card');
    var mxh = docEl(doc, 'div', 'section-head');
    mxh.appendChild(docEl(doc, 'h2', null, 'Subject × Stage Matrix'));
    mxh.appendChild(docEl(doc, 'span', null, 'Equal 20% weight per paper'));
    mx.appendChild(mxh);
    var tbl = docEl(doc, 'table', 'rep-table');
    var th = docEl(doc, 'thead'); var htr = docEl(doc, 'tr');
    ['Subject', 'Cls', 'R1', 'R2', 'R3', 'R4', 'T1', 'T2', '/ 110%'].forEach(function (lbl, i) { htr.appendChild(docEl(doc, 'th', i > 0 ? 'num' : null, lbl)); });
    th.appendChild(htr); tbl.appendChild(th);
    var tb = docEl(doc, 'tbody');
    DATA.subjects.forEach(function (sub) {
      var s = stats.perSubject[sub.id];
      var tr = docEl(doc, 'tr');
      tr.appendChild(docEl(doc, 'td', null, sub.code + ' · ' + sub.title.split('(')[0].trim()));
      STAGES.forEach(function (st) { tr.appendChild(docEl(doc, 'td', 'num', s.stagePts[st.key].toFixed(1) + '%')); });
      tr.appendChild(docEl(doc, 'td', 'num', fmtPct110(s.totalScore)));
      tb.appendChild(tr);
    });
    var ctr = docEl(doc, 'tr', 'combined');
    ctr.appendChild(docEl(doc, 'td', null, 'Combined (20% each)'));
    STAGES.forEach(function (st) { ctr.appendChild(docEl(doc, 'td', 'num', stats.combinedStagePts[st.key].toFixed(1) + '%')); });
    ctr.appendChild(docEl(doc, 'td', 'num', fmtPct110(stats.grandScore)));
    tb.appendChild(ctr); tbl.appendChild(tb); mx.appendChild(tbl); p.appendChild(mx);
    doc.body.appendChild(p);
  }

  async function handleExportPdf(feedbackTarget) {
    var btn = document.getElementById('export-pdf-btn');
    var lbl = document.getElementById('export-pdf-label');
    var dialogBtn = document.getElementById('export-pdf-dialog-btn');
    var filename = 'ca-final-progress-' + todayISO() + '.pdf';
    if (!window.pywebview || !window.pywebview.api || typeof window.pywebview.api.export_pdf !== 'function') {
      var ok = openBrowserPrintTab('CA Final Crack it !! — Progress Report', './report.css', buildBrowserProgressPrint);
      if (feedbackTarget) feedbackTarget.textContent = ok ? 'Opened print preview — choose "Save as PDF".' : 'Allow popups to export PDF.';
      return;
    }
    if (btn) btn.disabled = true;
    if (dialogBtn) dialogBtn.disabled = true;
    if (lbl) lbl.textContent = 'Exporting...';
    setSyncIndicator('Exporting PDF...', true);
    try {
      var res = await window.pywebview.api.export_pdf(JSON.stringify(state), filename);
      if (res && res.ok) {
        if (feedbackTarget) feedbackTarget.textContent = 'PDF saved: ' + res.filename;
        setSyncIndicator('PDF Saved', false);
      } else if (res && res.cancelled) {
        if (feedbackTarget) feedbackTarget.textContent = 'Export cancelled.';
        setSyncIndicator('Saved', false);
      } else {
        if (feedbackTarget) feedbackTarget.textContent = (res && res.error) || 'PDF export failed.';
        setSyncIndicator('PDF Failed', false);
      }
    } catch (_) {
      if (feedbackTarget) feedbackTarget.textContent = 'PDF export failed.';
      setSyncIndicator('PDF Failed', false);
    } finally {
      if (btn) btn.disabled = false;
      if (dialogBtn) dialogBtn.disabled = false;
      if (lbl) lbl.textContent = 'Export PDF';
      setTimeout(function () {
        if (serverApiAvailable) setSyncIndicator('Saved', false);
        else setSyncIndicator('Local', false);
      }, 2200);
    }
  }

  async function handleExportWeightagePdf() {
    var btn = document.getElementById('export-weightage-pdf-btn');
    var lbl = document.getElementById('export-weightage-pdf-label');
    var filename = 'ca-final-weightage-3page.pdf';
    if (!window.pywebview || !window.pywebview.api || typeof window.pywebview.api.export_weightage_pdf !== 'function') {
      var opened = openBrowserPrintTab('CA Final Attempt-wise Marks Weightage', './weightage-report.css', buildBrowserWeightagePrint);
      if (lbl) lbl.textContent = opened ? 'Print -> PDF' : 'Allow Popup';
      setTimeout(function () { if (lbl) lbl.textContent = 'Weightage PDF'; }, 2400);
      return;
    }
    if (btn) btn.disabled = true;
    if (lbl) lbl.textContent = 'Exporting...';
    setSyncIndicator('Exporting PDF...', true);
    try {
      var res = await window.pywebview.api.export_weightage_pdf(filename);
      if (res && res.ok) {
        if (lbl) lbl.textContent = 'Saved PDF';
        setSyncIndicator('PDF Saved', false);
      } else if (res && res.cancelled) {
        if (lbl) lbl.textContent = 'Weightage PDF';
        setSyncIndicator('Saved', false);
      } else {
        if (lbl) lbl.textContent = 'Failed';
        setSyncIndicator('PDF Failed', false);
      }
    } catch (_) {
      if (lbl) lbl.textContent = 'Failed';
      setSyncIndicator('PDF Failed', false);
    } finally {
      if (btn) btn.disabled = false;
      setTimeout(function () {
        if (lbl) lbl.textContent = 'Weightage PDF';
        if (serverApiAvailable) setSyncIndicator('Saved', false);
        else setSyncIndicator('Local', false);
      }, 2200);
    }
  }

  function wireTopControls() {
    var mainTablist = document.getElementById('main-tablist');
    document.querySelectorAll('.main-tab[data-main-tab]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        setMainTab(btn.dataset.mainTab, true, true);
      });
    });
    wireArrowKeyTabs(mainTablist, function (btn) {
      setMainTab(btn.dataset.mainTab, true, true);
    });

    document.getElementById('motion-toggle-btn').addEventListener('click', function () {
      applyMotion(!state.motionPaused, true);
    });

    document.getElementById('theme-select').addEventListener('change', function (e) {
      applyTheme(e.target.value, true);
    });

    document.getElementById('classes-search').addEventListener('input', function (e) {
      classesSearch = e.target.value;
      applyClassFilters();
    });
    document.getElementById('classes-status-filter').addEventListener('change', function (e) {
      classesStatusFilter = e.target.value;
      applyClassFilters();
    });
    document.getElementById('rev-search').addEventListener('input', function (e) {
      revSearch = e.target.value;
      applyRevFilters();
    });
    document.getElementById('rev-status-filter').addEventListener('change', function (e) {
      revStatusFilter = e.target.value;
      applyRevFilters();
    });

    document.getElementById('nav-countdown-pill').addEventListener('click', function () {
      setMainTab('overall', true, true);
      setTimeout(function () {
        var rm = document.getElementById('exam-remarks-input');
        if (rm) rm.focus();
      }, 80);
    });

    var remarksInput = document.getElementById('exam-remarks-input');
    if (remarksInput) {
      remarksInput.addEventListener('input', function (e) {
        state.examRemarks = e.target.value.slice(0, 300);
        scheduleSave();
      });
    }

    var exportPdfBtn = document.getElementById('export-pdf-btn');
    if (exportPdfBtn) {
      exportPdfBtn.addEventListener('click', function () {
        handleExportPdf(document.getElementById('import-feedback'));
      });
    }

    var exportPdfDialogBtn = document.getElementById('export-pdf-dialog-btn');
    if (exportPdfDialogBtn) {
      exportPdfDialogBtn.addEventListener('click', function () {
        handleExportPdf(document.getElementById('import-feedback'));
      });
    }

    var exportWeightageBtn = document.getElementById('export-weightage-pdf-btn');
    if (exportWeightageBtn) {
      exportWeightageBtn.addEventListener('click', handleExportWeightagePdf);
    }

    document.querySelectorAll('[data-chart-range]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        chartRange = btn.dataset.chartRange;
        document.querySelectorAll('[data-chart-range]').forEach(function (b) {
          b.classList.toggle('is-active', b.dataset.chartRange === chartRange);
        });
        if (lastOverallStats) renderDailyProgressChart(lastOverallStats);
      });
    });
  }

  var shieldReadyCbs = [];
  window.CA_APP_BRIDGE = {
    getRandomizer: function () { return state.randomizer; },
    setRandomizer: function (next) {
      state.randomizer = next;
      scheduleSave();
    },
    getTodayISO: todayISO,
    onStateReady: function (fn) {
      if (stateLoaded) fn();
      else shieldReadyCbs.push(fn);
    },
  };

  async function init() {
    renderClassesTab();
    renderRevisionsTab();
    renderOverallSkeleton();
    wireTopControls();
    wireDialogs();
    wireCursorGlow();
    startCountdown();
    wireCountdownSync();
    await loadInitialState();
    stateLoaded = true;
    shieldReadyCbs.forEach(function (fn) { try { fn(); } catch (_) {} });
    shieldReadyCbs = [];
    classRowRefs.forEach(function (_, id) { syncClassRowUI(id); });
    testRowRefs.forEach(function (_, id) { syncTestRowUI(id); });
    updateAllViews(true);
    updateCountdownUI();
    if ('serviceWorker' in navigator && window.location.protocol === 'https:') {
      navigator.serviceWorker.register('./sw.js').catch(function () {});
    }
  }

  init();
})();
