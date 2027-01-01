(function () {
  'use strict';

  var SUBJECTS = [
    { id: 'fr', label: 'FR' },
    { id: 'afm', label: 'AFM' },
    { id: 'audit', label: 'Audit' },
  ];
  var RATING_LABELS = { confident: 'Confident', revise: 'Revise', weak: 'Weak' };

  var bank = null;
  var bankSource = ''; // 'server' | 'local' | ''
  var bankUnavailable = false;
  var bankError = '';
  var mcqById = new Map();
  var caseById = new Map();
  var descById = new Map();
  var localMediaUrls = new Map();
  var resetArmed = false;
  var statusMsg = '';

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = String(text);
    return n;
  }

  function newSessionId() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  function defaultRandomizer() {
    return {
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
  }

  function getR() {
    if (window.CA_APP_BRIDGE && typeof window.CA_APP_BRIDGE.getRandomizer === 'function') {
      return window.CA_APP_BRIDGE.getRandomizer() || defaultRandomizer();
    }
    return defaultRandomizer();
  }

  function saveR(r) {
    if (window.CA_APP_BRIDGE && typeof window.CA_APP_BRIDGE.setRandomizer === 'function') {
      window.CA_APP_BRIDGE.setRandomizer(r);
    }
  }

  function today() {
    if (window.CA_APP_BRIDGE && typeof window.CA_APP_BRIDGE.getTodayISO === 'function') {
      return window.CA_APP_BRIDGE.getTodayISO();
    }
    var d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function touchStreak(r) {
    var t = today();
    if (r.streakDates.indexOf(t) === -1) {
      r.streakDates.push(t);
      r.streakDates.sort();
      if (r.streakDates.length > 730) r.streakDates = r.streakDates.slice(-730);
    }
  }

  function computeStreak(dates) {
    if (!dates || !dates.length) return 0;
    var set = new Set(dates);
    var d = new Date();
    var iso = function (dt) {
      return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
    };
    if (!set.has(iso(d))) d.setDate(d.getDate() - 1);
    var count = 0;
    while (set.has(iso(d))) {
      count += 1;
      d.setDate(d.getDate() - 1);
    }
    return count;
  }

  function shuffle(arr) {
    var copy = arr.slice();
    for (var i = copy.length - 1; i > 0; i -= 1) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function clearLocalMediaUrls() {
    localMediaUrls.forEach(function (u) {
      try { URL.revokeObjectURL(u); } catch (_) {}
    });
    localMediaUrls.clear();
  }

  function indexBank(data, sourceKind) {
    bank = data;
    bankSource = sourceKind;
    bankUnavailable = false;
    bankError = '';
    mcqById.clear();
    caseById.clear();
    descById.clear();
    (bank.mcqs || []).forEach(function (m) { mcqById.set(m.id, m); });
    (bank.caseScenarios || []).forEach(function (c) { caseById.set(c.id, c); });
    (bank.descriptive || []).forEach(function (d) { descById.set(d.id, d); });
  }

  function isLocalServerHost() {
    var h = window.location.hostname;
    return h === '127.0.0.1' || h === 'localhost';
  }

  function rerenderKeepScroll() {
    var y = window.scrollY;
    render();
    if (Math.abs(window.scrollY - y) > 2) {
      window.scrollTo(0, y);
    }
  }

  function sourcesForSubject(sub) {
    if (!bank) return [];
    var s = new Set();
    bank.mcqs.forEach(function (m) { if (m.subject === sub) s.add(m.source); });
    bank.descriptive.forEach(function (d) { if (d.subject === sub) s.add(d.source); });
    return Array.from(s).sort();
  }

  function filteredPool(sub, sourceFilter) {
    var allMcqs = bank.mcqs.filter(function (m) {
      return m.subject === sub && (sourceFilter === 'all' || m.source === sourceFilter);
    });
    var allCases = bank.caseScenarios.filter(function (c) {
      return c.subject === sub && c.mcqIds.length > 0 && (sourceFilter === 'all' || c.source === sourceFilter);
    });
    var allDesc = bank.descriptive.filter(function (d) {
      return d.subject === sub && (sourceFilter === 'all' || d.source === sourceFilter);
    });
    return { allMcqs: allMcqs, allCases: allCases, allDesc: allDesc };
  }

  function upsertHistoryEntry(r) {
    var ld = r.lastDraw;
    if (!ld) return;
    if (!ld.sessionId) ld.sessionId = newSessionId();
    var mcCorrect = 0;
    var mcTotal = ld.mcqIds.length;
    ld.mcqIds.forEach(function (id) {
      var m = mcqById.get(id);
      if (m && ld.mcqAnswers && ld.mcqAnswers[id] === m.correctOption) mcCorrect += 1;
    });
    var dItem = ld.descId ? descById.get(ld.descId) : null;
    var dAtt = ld.descId ? r.descAttempts[ld.descId] : null;
    var entry = {
      sessionId: ld.sessionId,
      date: today(),
      ts: new Date().toISOString(),
      subject: ld.subject,
      mcqMode: ld.mcqMode,
      mcqCorrect: mcCorrect,
      mcqTotal: mcTotal,
      descId: ld.descId || '',
      descLabel: dItem ? dItem.label : '',
      descRating: dAtt ? dAtt.rating : '',
    };
    var idx = r.history.findIndex(function (h) { return h.sessionId && h.sessionId === ld.sessionId; });
    if (idx >= 0) {
      r.history[idx] = entry;
    } else {
      r.history.push(entry);
      if (r.history.length > 200) r.history = r.history.slice(-200);
    }
  }

  function pickDraw(sub, mode, sourceFilter, noRepeat) {
    var r = getR();
    var pool = filteredPool(sub, sourceFilter);
    var usedM = new Set(r.usedMcqs);
    var usedC = new Set(r.usedCases);
    var usedD = new Set(r.usedDesc);
    var notes = [];

    // 1. Pick 1 descriptive question
    var descCand = noRepeat ? pool.allDesc.filter(function (d) { return !usedD.has(d.id); }) : pool.allDesc;
    if (noRepeat && descCand.length === 0 && pool.allDesc.length > 0) {
      var idsD = new Set(pool.allDesc.map(function (d) { return d.id; }));
      r.usedDesc = r.usedDesc.filter(function (x) { return !idsD.has(x); });
      usedD = new Set(r.usedDesc);
      descCand = pool.allDesc;
      notes.push('Descriptive pool cycled.');
    }
    var descPick = descCand.length ? shuffle(descCand)[0] : null;

    // 2. Pick MCQs (STRICTLY standalone in Individual mode; never leak case-dependent MCQs without their passage)
    var mcqIds = [];
    var caseId = null;
    if (mode === 'case') {
      var caseCand = noRepeat ? pool.allCases.filter(function (c) { return !usedC.has(c.id); }) : pool.allCases;
      if (noRepeat && caseCand.length === 0 && pool.allCases.length > 0) {
        var idsC = new Set(pool.allCases.map(function (c) { return c.id; }));
        r.usedCases = r.usedCases.filter(function (x) { return !idsC.has(x); });
        usedC = new Set(r.usedCases);
        caseCand = pool.allCases;
        notes.push('Case scenario pool cycled.');
      }
      if (caseCand.length) {
        var chosenCase = shuffle(caseCand)[0];
        caseId = chosenCase.id;
        mcqIds = chosenCase.mcqIds.slice();
        if (noRepeat && r.usedCases.indexOf(caseId) === -1) r.usedCases.push(caseId);
      } else {
        notes.push('No case scenarios in this source — switch to 5 Individual MCQs or All Sources.');
      }
    } else {
      var indivPool = pool.allMcqs.filter(function (m) { return m.kind === 'individual' && !m.caseId; });
      if (indivPool.length === 0) {
        notes.push('No standalone MCQs in this source — switch to 1 Case Scenario or All Sources.');
      } else {
        var want = Math.min(5, indivPool.length);
        var mcqCand = noRepeat ? indivPool.filter(function (m) { return !usedM.has(m.id); }) : indivPool;
        if (noRepeat && mcqCand.length < want) {
          var idsM = new Set(indivPool.map(function (m) { return m.id; }));
          r.usedMcqs = r.usedMcqs.filter(function (x) { return !idsM.has(x); });
          usedM = new Set(r.usedMcqs);
          mcqCand = indivPool;
          notes.push('Standalone MCQ pool cycled.');
        }
        mcqIds = shuffle(mcqCand).slice(0, want).map(function (m) { return m.id; });
        if (noRepeat) {
          mcqIds.forEach(function (id) {
            if (r.usedMcqs.indexOf(id) === -1) r.usedMcqs.push(id);
          });
        }
        if (want < 5) {
          notes.push('This source has ' + want + ' standalone MCQ' + (want === 1 ? '' : 's') + ' (case MCQs excluded).');
        }
      }
    }

    if (descPick && noRepeat && r.usedDesc.indexOf(descPick.id) === -1) {
      r.usedDesc.push(descPick.id);
    }

    r.activeSubject = sub;
    r.mcqMode = mode;
    r.sourceFilter = sourceFilter;
    r.noRepeat = noRepeat;
    r.lastDraw = {
      sessionId: newSessionId(),
      subject: sub,
      mcqMode: mode,
      mcqIds: mcqIds,
      caseId: caseId,
      descId: descPick ? descPick.id : null,
      answerRevealed: false,
      mcqAnswers: {},
      kind: 'draw',
    };
    statusMsg = notes.join(' ');
    saveR(r);
    render();
  }

  function recordMcqAnswer(mcqId, letter) {
    var r = getR();
    var m = mcqById.get(mcqId);
    if (!m) return;
    var ok = letter === m.correctOption;
    var prev = r.mcqAttempts[mcqId];
    r.mcqAttempts[mcqId] = {
      choice: letter,
      correct: ok,
      date: today(),
      wrongCount: (prev ? prev.wrongCount : 0) + (ok ? 0 : 1),
      flagged: prev ? Boolean(prev.flagged) : false,
      ts: new Date().toISOString(),
    };
    if (r.lastDraw) {
      if (!r.lastDraw.mcqAnswers) r.lastDraw.mcqAnswers = {};
      r.lastDraw.mcqAnswers[mcqId] = letter;
      upsertHistoryEntry(r);
    }
    touchStreak(r);
    saveR(r);
    rerenderKeepScroll();
  }

  function toggleMcqFlag(mcqId) {
    var r = getR();
    var prev = r.mcqAttempts[mcqId];
    var m = mcqById.get(mcqId);
    if (!m) return;
    if (prev) {
      prev.flagged = !prev.flagged;
    } else {
      r.mcqAttempts[mcqId] = {
        choice: '',
        correct: false,
        date: '',
        wrongCount: 0,
        flagged: true,
        ts: new Date().toISOString(),
      };
    }
    saveR(r);
    rerenderKeepScroll();
  }

  function setDescRating(descId, rating) {
    var r = getR();
    var prev = r.descAttempts[descId];
    r.descAttempts[descId] = {
      rating: rating,
      date: today(),
      flagged: prev ? Boolean(prev.flagged) : false,
      count: (prev ? prev.count : 0) + 1,
      ts: new Date().toISOString(),
    };
    if (r.lastDraw) upsertHistoryEntry(r);
    touchStreak(r);
    saveR(r);
    rerenderKeepScroll();
  }

  function toggleDescFlag(descId) {
    var r = getR();
    var prev = r.descAttempts[descId];
    r.descAttempts[descId] = {
      rating: prev ? prev.rating : '',
      date: prev ? prev.date : '',
      flagged: prev ? !prev.flagged : true,
      count: prev ? prev.count : 0,
      ts: new Date().toISOString(),
    };
    saveR(r);
    rerenderKeepScroll();
  }

  function finishAndLogSession() {
    var r = getR();
    var ld = r.lastDraw;
    if (!ld) return;
    upsertHistoryEntry(r);
    var mcCorrect = 0;
    var mcTotal = ld.mcqIds.length;
    ld.mcqIds.forEach(function (id) {
      var m = mcqById.get(id);
      if (m && ld.mcqAnswers && ld.mcqAnswers[id] === m.correctOption) mcCorrect += 1;
    });
    touchStreak(r);
    statusMsg = 'Session saved to history (' + mcCorrect + '/' + mcTotal + ' MCQs).';
    saveR(r);
    rerenderKeepScroll();
  }

  function resetSubjectPool(sub) {
    var r = getR();
    var mIds = new Set(bank.mcqs.filter(function (m) { return m.subject === sub; }).map(function (m) { return m.id; }));
    var cIds = new Set(bank.caseScenarios.filter(function (c) { return c.subject === sub; }).map(function (c) { return c.id; }));
    var dIds = new Set(bank.descriptive.filter(function (d) { return d.subject === sub; }).map(function (d) { return d.id; }));
    r.usedMcqs = r.usedMcqs.filter(function (id) { return !mIds.has(id); });
    r.usedCases = r.usedCases.filter(function (id) { return !cIds.has(id); });
    r.usedDesc = r.usedDesc.filter(function (id) { return !dIds.has(id); });
    resetArmed = false;
    statusMsg = sub.toUpperCase() + ' no-repeat pool reset. Your scores & history are kept.';
    saveR(r);
    rerenderKeepScroll();
  }

  function updateNavBadge(r) {
    var badge = document.getElementById('nav-shield-badge');
    if (!badge) return;
    if (!bank) {
      badge.textContent = '0';
      return;
    }
    var mcqDone = Object.keys(r.mcqAttempts).filter(function (id) { return mcqById.has(id) && r.mcqAttempts[id].date; }).length;
    var descDone = Object.keys(r.descAttempts).filter(function (id) { return descById.has(id) && r.descAttempts[id].rating; }).length;
    badge.textContent = String(mcqDone + descDone);
  }

  function resolveMediaUrl(fname) {
    if (localMediaUrls.has(fname)) return localMediaUrls.get(fname);
    if (bankSource === 'local') return '';
    return '/api/shield-media/' + encodeURIComponent(fname);
  }

  function buildMediaImg(fname, altText) {
    var url = resolveMediaUrl(fname);
    if (!url) {
      return el('div', 'shield-missing-img', 'Image "' + fname + '" — load your local shield_media/ folder above to view PDF crops.');
    }
    var img = document.createElement('img');
    img.className = 'shield-doc-img';
    img.src = url;
    img.alt = altText;
    img.decoding = 'async';
    return img;
  }

  function openShieldBrowserPrint(payload, titleText) {
    var win = window.open('', '_blank');
    if (!win) return false;
    var doc = win.document;
    doc.head.replaceChildren();
    doc.title = titleText;
    ['./fonts.css', './shield-report.css'].forEach(function (rel) {
      var ln = doc.createElement('link');
      ln.rel = 'stylesheet';
      ln.href = new URL(rel, window.location.href).href;
      doc.head.appendChild(ln);
    });
    doc.body.replaceChildren();
    var p = function (tag, cls, txt) {
      var n = doc.createElement(tag);
      if (cls) n.className = cls;
      if (txt !== undefined && txt !== null) n.textContent = String(txt);
      return n;
    };
    var mkImg = function (fn, alt) {
      var u = resolveMediaUrl(fn);
      if (!u) return p('div', 'sr-case-text', 'Image omitted (load shield_media/ folder first): ' + fn);
      var im = doc.createElement('img');
      im.className = 'sr-doc-img';
      im.src = u.indexOf('blob:') === 0 ? u : new URL(u, window.location.href).href;
      im.alt = alt;
      return im;
    };
    var isAns = payload.mode === 'answer';
    var hdr = p('header', 'sr-header');
    var hl = p('div');
    hl.appendChild(p('span', 'sr-eyebrow' + (isAns ? ' is-answer' : ''), isAns ? 'Suggested Answer Key · Randomizer Shield' : 'Question Paper · Randomizer Shield'));
    hl.appendChild(p('h1', 'sr-title', titleText));
    hdr.appendChild(hl);
    doc.body.appendChild(hdr);
    var dq = payload.descId ? descById.get(payload.descId) : null;
    var csObj = payload.caseId ? caseById.get(payload.caseId) : null;
    var mcqs = (payload.mcqIds || []).map(function (id) { return mcqById.get(id); }).filter(Boolean);
    if (!isAns) {
      if (dq) {
        var s1 = p('section', 'sr-section');
        var h1 = p('div', 'sr-section-head');
        h1.appendChild(p('h2', null, 'Part A — Descriptive (' + dq.label + ')'));
        h1.appendChild(p('span', null, dq.source + (dq.marks ? ' · ' + dq.marks + ' Marks' : '')));
        s1.appendChild(h1);
        dq.qImages.forEach(function (fn) { s1.appendChild(mkImg(fn, dq.label)); });
        doc.body.appendChild(s1);
      }
      if (mcqs.length) {
        var s2 = p('section', 'sr-section' + (dq ? ' sr-page-break' : ''));
        var h2 = p('div', 'sr-section-head');
        h2.appendChild(p('h2', null, csObj ? 'Part B — ' + csObj.title : 'Part B — Individual MCQs (' + mcqs.length + ')'));
        s2.appendChild(h2);
        if (csObj && csObj.images) csObj.images.forEach(function (fn) { s2.appendChild(mkImg(fn, csObj.title)); });
        mcqs.forEach(function (m, i) {
          var card = p('article', 'sr-mcq-card');
          var cm = p('div', 'sr-mcq-meta');
          cm.appendChild(p('span', null, 'MCQ ' + (i + 1) + ' (#' + m.num + ') · ' + m.source));
          cm.appendChild(p('span', null, m.marks + ' Marks'));
          card.appendChild(cm);
          card.appendChild(p('p', 'sr-mcq-prompt', m.prompt));
          (m.images || []).forEach(function (fn) { card.appendChild(mkImg(fn, 'MCQ ' + (i + 1))); });
          var og = p('div', 'sr-opts');
          ['A', 'B', 'C', 'D'].forEach(function (let_) {
            var o = p('div', 'sr-opt');
            o.appendChild(p('strong', null, '(' + let_ + ')'));
            o.appendChild(doc.createTextNode(m.options[let_] || ''));
            og.appendChild(o);
          });
          card.appendChild(og);
          s2.appendChild(card);
        });
        doc.body.appendChild(s2);
      }
    } else {
      if (mcqs.length) {
        var sa = p('section', 'sr-section');
        var ha = p('div', 'sr-section-head is-answer');
        ha.appendChild(p('h2', null, 'MCQ Answer Key (' + mcqs.length + ' MCQs)'));
        sa.appendChild(ha);
        var tbl = p('table', 'sr-table');
        var th = doc.createElement('thead');
        var htr = doc.createElement('tr');
        ['MCQ', 'Source', 'Key', 'Explanation / Note'].forEach(function (t, i) { htr.appendChild(p('th', i === 0 || i === 2 ? 'center' : null, t)); });
        th.appendChild(htr); tbl.appendChild(th);
        var tb = doc.createElement('tbody');
        mcqs.forEach(function (m, i) {
          var tr = doc.createElement('tr');
          tr.appendChild(p('td', 'center', (i + 1) + ' (#' + m.num + ')'));
          tr.appendChild(p('td', null, m.source));
          var kt = p('td', 'center'); kt.appendChild(p('span', 'sr-ans-badge', m.correctOption)); tr.appendChild(kt);
          tr.appendChild(p('td', 'sr-expl-text', m.explanation || 'Verified against official source answer key.'));
          tb.appendChild(tr);
        });
        tbl.appendChild(tb); sa.appendChild(tbl); doc.body.appendChild(sa);
      }
      if (dq) {
        var sd = p('section', 'sr-section' + (mcqs.length ? ' sr-page-break' : ''));
        var hd = p('div', 'sr-section-head is-answer');
        hd.appendChild(p('h2', null, 'Descriptive Suggested Answer (' + dq.label + ')'));
        hd.appendChild(p('span', null, dq.source + (dq.marks ? ' · ' + dq.marks + ' Marks' : '')));
        sd.appendChild(hd);
        dq.aImages.forEach(function (fn) { sd.appendChild(mkImg(fn, dq.label + ' Answer')); });
        doc.body.appendChild(sd);
      }
    }
    setTimeout(function () { win.focus(); win.print(); }, 450);
    return true;
  }

  async function exportShieldPdf(mode, btnEl) {
    var r = getR();
    var ld = r.lastDraw;
    if (!ld) return;
    var payload = {
      mode: mode === 'answer' ? 'answer' : 'question',
      subject: ld.subject,
      mcqMode: ld.mcqMode,
      mcqIds: ld.mcqIds || [],
      caseId: ld.caseId || null,
      descId: ld.descId || null,
    };
    var filename = 'ca-final-' + ld.subject + '-' + (payload.mode === 'answer' ? 'answer-key' : 'question-paper') + '-' + today() + '.pdf';
    var origTxt = btnEl ? btnEl.textContent : '';
    if (!window.pywebview || !window.pywebview.api || typeof window.pywebview.api.export_shield_pdf !== 'function') {
      var ok = openShieldBrowserPrint(payload, 'CA Final ' + ld.subject.toUpperCase() + ' — ' + (payload.mode === 'answer' ? 'Answer Key' : 'Question Paper'));
      statusMsg = ok ? 'Opened print preview — choose "Save as PDF".' : 'Allow popups to export PDF.';
      rerenderKeepScroll();
      return;
    }
    if (btnEl) { btnEl.disabled = true; btnEl.textContent = 'Exporting...'; }
    try {
      var res = await window.pywebview.api.export_shield_pdf(JSON.stringify(payload), filename);
      if (res && res.ok) statusMsg = 'Saved PDF: ' + res.filename;
      else if (res && res.cancelled) statusMsg = 'PDF export cancelled.';
      else statusMsg = (res && res.error) || 'PDF export failed.';
    } catch (_) {
      statusMsg = 'PDF export failed.';
    } finally {
      if (btnEl) { btnEl.disabled = false; btnEl.textContent = origTxt; }
      rerenderKeepScroll();
    }
  }

  function handleLocalBankFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var parsed = JSON.parse(String(reader.result || ''));
        if (!parsed || !Array.isArray(parsed.mcqs) || !Array.isArray(parsed.descriptive) || !Array.isArray(parsed.caseScenarios)) {
          throw new Error('Invalid shield_bank.json structure.');
        }
        indexBank(parsed, 'local');
        statusMsg = 'Loaded local bank (' + parsed.mcqs.length + ' MCQs, ' + parsed.descriptive.length + ' Descriptive). Select shield_media/ folder if you want PDF images.';
      } catch (err) {
        statusMsg = 'Could not read JSON: ' + (err && err.message ? err.message : 'invalid file');
      }
      render();
    };
    reader.readAsText(file);
  }

  function handleLocalMediaFiles(fileList) {
    if (!fileList || !fileList.length) return;
    clearLocalMediaUrls();
    var count = 0;
    for (var i = 0; i < fileList.length; i += 1) {
      var f = fileList[i];
      if (f && /\.jpg$/i.test(f.name)) {
        localMediaUrls.set(f.name, URL.createObjectURL(f));
        count += 1;
      }
    }
    statusMsg = 'Loaded ' + count + ' local PDF image slices (stays in your browser — never uploaded).';
    render();
  }

  function buildLocalLoaderControls() {
    var wrap = el('div', 'shield-loader-actions');

    var jsonInput = document.createElement('input');
    jsonInput.type = 'file';
    jsonInput.accept = '.json,application/json';
    jsonInput.className = 'sr-only';
    jsonInput.id = 'shield-local-json-input';
    jsonInput.addEventListener('change', function () {
      handleLocalBankFile(jsonInput.files && jsonInput.files[0]);
      jsonInput.value = '';
    });

    var jsonBtn = el('button', 'ui-btn ui-btn-primary', bank ? 'Reload shield_bank.json' : 'Load shield_bank.json');
    jsonBtn.type = 'button';
    jsonBtn.addEventListener('click', function () { jsonInput.click(); });

    var mediaInput = document.createElement('input');
    mediaInput.type = 'file';
    mediaInput.multiple = true;
    mediaInput.setAttribute('webkitdirectory', '');
    mediaInput.className = 'sr-only';
    mediaInput.id = 'shield-local-media-input';
    mediaInput.addEventListener('change', function () {
      handleLocalMediaFiles(mediaInput.files);
      mediaInput.value = '';
    });

    var mediaBtn = el('button', 'ui-btn ui-btn-ghost', localMediaUrls.size ? 'Media Loaded (' + localMediaUrls.size + ')' : 'Load shield_media/ Folder');
    mediaBtn.type = 'button';
    mediaBtn.addEventListener('click', function () { mediaInput.click(); });

    wrap.appendChild(jsonInput);
    wrap.appendChild(jsonBtn);
    wrap.appendChild(mediaInput);
    wrap.appendChild(mediaBtn);
    return wrap;
  }

  function openReviewDialog(sub) {
    var dialog = document.getElementById('shield-review-dialog');
    var list = document.getElementById('shield-review-list');
    var title = document.getElementById('shield-review-title');
    if (!dialog || !list || !bank) return;
    var r = getR();
    title.textContent = sub.toUpperCase() + ' Review Queue';
    list.replaceChildren();

    var wrongOrFlaggedMcqs = bank.mcqs.filter(function (m) {
      if (m.subject !== sub) return false;
      var a = r.mcqAttempts[m.id];
      return a && ((a.date && !a.correct) || a.flagged);
    });
    var reviewDesc = bank.descriptive.filter(function (d) {
      if (d.subject !== sub) return false;
      var a = r.descAttempts[d.id];
      return a && (a.flagged || a.rating === 'weak' || a.rating === 'revise');
    });

    if (!wrongOrFlaggedMcqs.length && !reviewDesc.length) {
      list.appendChild(el('p', 'shield-empty-sub', 'Nothing flagged or wrong in ' + sub.toUpperCase() + ' yet. Keep practicing!'));
      dialog.showModal();
      return;
    }

    if (wrongOrFlaggedMcqs.length) {
      list.appendChild(el('span', 'shield-kpi-label', 'MCQs (' + wrongOrFlaggedMcqs.length + ')'));
      wrongOrFlaggedMcqs.forEach(function (m) {
        var a = r.mcqAttempts[m.id];
        var row = el('div', 'shield-review-row');
        var info = el('div', 'shield-review-info');
        info.appendChild(el('span', 'shield-review-title', 'MCQ #' + m.num + ' · ' + m.prompt.slice(0, 90)));
        var subLine = m.source + (a.date && !a.correct ? ' · Wrong' : '') + (a.flagged ? ' · Flagged' : '');
        info.appendChild(el('span', 'shield-kpi-sub', subLine));
        var btn = el('button', 'shield-chip-btn', 'Practice');
        btn.type = 'button';
        btn.addEventListener('click', function () {
          var st = getR();
          st.activeSubject = sub;
          st.lastDraw = {
            sessionId: newSessionId(),
            subject: sub,
            mcqMode: m.caseId ? 'case' : 'individual',
            mcqIds: m.caseId && caseById.has(m.caseId) ? caseById.get(m.caseId).mcqIds.slice() : [m.id],
            caseId: m.caseId || null,
            descId: null,
            answerRevealed: false,
            mcqAnswers: {},
            kind: 'review',
          };
          saveR(st);
          dialog.close();
          render();
        });
        row.appendChild(info);
        row.appendChild(btn);
        list.appendChild(row);
      });
    }

    if (reviewDesc.length) {
      list.appendChild(el('span', 'shield-kpi-label', 'Descriptive (' + reviewDesc.length + ')'));
      reviewDesc.forEach(function (d) {
        var a = r.descAttempts[d.id];
        var row = el('div', 'shield-review-row');
        var info = el('div', 'shield-review-info');
        info.appendChild(el('span', 'shield-review-title', d.label + ' · ' + (d.preview || d.source)));
        var subLine = d.source + (a.rating ? ' · ' + RATING_LABELS[a.rating] : '') + (a.flagged ? ' · Flagged' : '');
        info.appendChild(el('span', 'shield-kpi-sub', subLine));
        var btn = el('button', 'shield-chip-btn', 'Open');
        btn.type = 'button';
        btn.addEventListener('click', function () {
          var st = getR();
          st.activeSubject = sub;
          st.lastDraw = {
            sessionId: newSessionId(),
            subject: sub,
            mcqMode: st.mcqMode,
            mcqIds: [],
            caseId: null,
            descId: d.id,
            answerRevealed: false,
            mcqAnswers: {},
            kind: 'review',
          };
          saveR(st);
          dialog.close();
          render();
        });
        row.appendChild(info);
        row.appendChild(btn);
        list.appendChild(row);
      });
    }
    dialog.showModal();
  }

  function renderMcqCard(mcq, r, ld, idxLabel) {
    var card = el('article', 'shield-mcq-card');
    var head = el('div', 'shield-mcq-head');
    var tags = el('div', 'shield-card-title-group');
    tags.appendChild(el('span', 'shield-tag is-accent', idxLabel));
    tags.appendChild(el('span', 'shield-tag', mcq.source));
    tags.appendChild(el('span', 'shield-tag', mcq.marks + 'm'));
    if (mcq.caseId && !ld.caseId) {
      tags.appendChild(el('span', 'shield-tag is-warn', 'Case MCQ'));
    }
    var att = r.mcqAttempts[mcq.id];
    var flagBtn = el('button', 'shield-chip-btn' + (att && att.flagged ? ' is-flagged' : ''), att && att.flagged ? 'Flagged' : 'Flag');
    flagBtn.type = 'button';
    flagBtn.addEventListener('click', function () { toggleMcqFlag(mcq.id); });
    head.appendChild(tags);
    head.appendChild(flagBtn);
    card.appendChild(head);

    // Defensive recovery: if a legacy saved draw holds a case MCQ without caseId, surface its passage inline
    if (mcq.caseId && !ld.caseId && caseById.has(mcq.caseId)) {
      var parentCs = caseById.get(mcq.caseId);
      if (parentCs.images && parentCs.images.length) {
        var csInline = el('div', 'shield-paper-well');
        parentCs.images.forEach(function (fn) { csInline.appendChild(buildMediaImg(fn, parentCs.title)); });
        card.appendChild(csInline);
      } else if (parentCs.text) {
        card.appendChild(el('div', 'shield-case-text', parentCs.text));
      }
    }

    card.appendChild(el('p', 'shield-mcq-prompt', mcq.prompt));

    if (mcq.images && mcq.images.length) {
      var well = el('div', 'shield-paper-well');
      mcq.images.forEach(function (fn) { well.appendChild(buildMediaImg(fn, 'MCQ ' + mcq.num + ' table')); });
      card.appendChild(well);
    }

    var chosen = ld.mcqAnswers ? ld.mcqAnswers[mcq.id] : null;
    var optsGrid = el('div', 'shield-opts-grid');
    ['A', 'B', 'C', 'D'].forEach(function (letter) {
      var cls = 'shield-opt-btn';
      if (chosen) {
        if (letter === mcq.correctOption) cls += ' is-correct';
        else if (letter === chosen) cls += ' is-wrong';
      }
      var btn = el('button', cls);
      btn.type = 'button';
      if (chosen) btn.disabled = true;
      btn.appendChild(el('span', 'shield-opt-key', letter));
      btn.appendChild(el('span', null, mcq.options[letter] || ''));
      btn.addEventListener('click', function () {
        if (!chosen) recordMcqAnswer(mcq.id, letter);
      });
      optsGrid.appendChild(btn);
    });
    card.appendChild(optsGrid);

    if (chosen) {
      var ok = chosen === mcq.correctOption;
      var fb = el('div', 'shield-expl');
      fb.textContent = (ok ? 'Correct — Option ' + mcq.correctOption : 'Incorrect — You picked ' + chosen + ', Answer is Option ' + mcq.correctOption) +
        (mcq.explanation ? '. ' + mcq.explanation : '.');
      card.appendChild(fb);
    }
    return card;
  }

  function render() {
    var root = document.getElementById('shield-root');
    if (!root) return;
    root.replaceChildren();

    var r = getR();
    updateNavBadge(r);

    if (bankUnavailable || bankError) {
      var box = el('div', 'shield-empty');
      if (bankUnavailable && !isLocalServerHost()) {
        box.appendChild(el('h2', 'shield-empty-title', 'Randomizer Shield — Load Local Bank'));
        box.appendChild(el('p', 'shield-empty-sub', 'Copyrighted coaching test-series PDFs are kept off public GitHub. Pick your local data\\shield_bank.json (and optional data\\shield_media\\ folder) below — files stay strictly in your browser and are never uploaded.'));
      } else {
        box.appendChild(el('h2', 'shield-empty-title', 'Randomizer Shield Bank Unavailable'));
        box.appendChild(el('p', 'shield-empty-sub', bankError || 'Place data\\shield_bank.json alongside CA Final Crack it !! v1.exe, or load it manually below.'));
      }
      if (statusMsg) box.appendChild(el('div', 'shield-notice', statusMsg));
      box.appendChild(buildLocalLoaderControls());
      root.appendChild(box);
      return;
    }

    if (!bank) {
      var waitBox = el('div', 'shield-empty');
      waitBox.appendChild(el('h2', 'shield-empty-title', 'Loading verified question bank...'));
      root.appendChild(waitBox);
      return;
    }

    if (bankSource === 'local') {
      var localBar = el('section', 'shield-card');
      var lRow = el('div', 'shield-card-head');
      lRow.style.borderBottom = '0';
      lRow.style.paddingBottom = '0';
      var lInfo = el('div', 'shield-actions-row');
      lInfo.appendChild(el('span', 'shield-tag is-accent', 'Local Browser Mode'));
      lInfo.appendChild(el('span', 'shield-kpi-sub', bank.mcqs.length + ' MCQs · ' + bank.descriptive.length + ' Descriptive · ' + localMediaUrls.size + ' images loaded'));
      lRow.appendChild(lInfo);
      lRow.appendChild(buildLocalLoaderControls());
      localBar.appendChild(lRow);
      root.appendChild(localBar);
    }

    var sub = r.activeSubject || 'fr';
    var mode = r.mcqMode || 'individual';
    var srcFilter = r.sourceFilter || 'all';
    var validSources = sourcesForSubject(sub);
    if (srcFilter !== 'all' && validSources.indexOf(srcFilter) === -1) srcFilter = 'all';

    // 1. Controls bar
    var ctrl = el('div', 'shield-controls');
    var left = el('div', 'shield-controls-left');

    var subTabs = el('div', 'segmented-tabs sub-tablist');
    subTabs.setAttribute('role', 'tablist');
    SUBJECTS.forEach(function (s) {
      var totalS = bank.mcqs.filter(function (m) { return m.subject === s.id; }).length +
        bank.descriptive.filter(function (d) { return d.subject === s.id; }).length;
      var btn = el('button', 'seg-tab sub-tab');
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', s.id === sub ? 'true' : 'false');
      btn.appendChild(el('span', null, s.label));
      btn.appendChild(el('span', 'tab-chip num', String(totalS)));
      btn.addEventListener('click', function () {
        var st = getR();
        st.activeSubject = s.id;
        st.sourceFilter = 'all';
        resetArmed = false;
        statusMsg = '';
        saveR(st);
        render();
      });
      subTabs.appendChild(btn);
    });
    left.appendChild(subTabs);

    var modeWrap = el('div', 'shield-mode-toggle');
    [
      { id: 'individual', label: '5 Individual MCQs' },
      { id: 'case', label: '1 Case Scenario' },
    ].forEach(function (md) {
      var b = el('button', 'shield-mode-btn' + (mode === md.id ? ' is-active' : ''), md.label);
      b.type = 'button';
      b.addEventListener('click', function () {
        var st = getR();
        st.mcqMode = md.id;
        saveR(st);
        render();
      });
      modeWrap.appendChild(b);
    });
    left.appendChild(modeWrap);

    var right = el('div', 'shield-controls-right');
    var sel = el('select', 'ui-select');
    sel.setAttribute('aria-label', 'Filter source PDF');
    var allOpt = el('option', null, 'All Sources');
    allOpt.value = 'all';
    sel.appendChild(allOpt);
    validSources.forEach(function (src) {
      var opt = el('option', null, src);
      opt.value = src;
      sel.appendChild(opt);
    });
    sel.value = srcFilter;
    sel.addEventListener('change', function () {
      var st = getR();
      st.sourceFilter = sel.value;
      saveR(st);
      render();
    });
    right.appendChild(sel);

    var nrBtn = el('button', 'shield-toggle-btn' + (r.noRepeat ? ' is-active' : ''), r.noRepeat ? 'No Repeat: On' : 'No Repeat: Off');
    nrBtn.type = 'button';
    nrBtn.addEventListener('click', function () {
      var st = getR();
      st.noRepeat = !st.noRepeat;
      saveR(st);
      rerenderKeepScroll();
    });
    right.appendChild(nrBtn);

    var revBtn = el('button', 'ui-btn ui-btn-ghost', 'Review Queue');
    revBtn.type = 'button';
    revBtn.addEventListener('click', function () { openReviewDialog(sub); });
    right.appendChild(revBtn);

    var drawBtn = el('button', 'ui-btn ui-btn-primary', 'Draw Random Set');
    drawBtn.type = 'button';
    drawBtn.addEventListener('click', function () {
      pickDraw(sub, mode, srcFilter, r.noRepeat);
    });
    right.appendChild(drawBtn);

    ctrl.appendChild(left);
    ctrl.appendChild(right);
    root.appendChild(ctrl);

    if (statusMsg) {
      root.appendChild(el('div', 'shield-notice', statusMsg));
    }

    // 2. KPI Cards (per active subject)
    var subMcqs = bank.mcqs.filter(function (m) { return m.subject === sub; });
    var subCases = bank.caseScenarios.filter(function (c) { return c.subject === sub && c.mcqIds.length > 0; });
    var subDesc = bank.descriptive.filter(function (d) { return d.subject === sub; });

    var mcqAttempted = 0;
    var mcqRight = 0;
    subMcqs.forEach(function (m) {
      var a = r.mcqAttempts[m.id];
      if (a && a.date) {
        mcqAttempted += 1;
        if (a.correct) mcqRight += 1;
      }
    });
    var accPct = mcqAttempted > 0 ? Math.round((mcqRight / mcqAttempted) * 100) : 0;

    var casesDone = 0;
    subCases.forEach(function (c) {
      var doneCount = c.mcqIds.filter(function (id) { return r.mcqAttempts[id] && r.mcqAttempts[id].date; }).length;
      if (doneCount === c.mcqIds.length) casesDone += 1;
    });

    var descDone = 0;
    var cCnt = 0, rvCnt = 0, wCnt = 0;
    subDesc.forEach(function (d) {
      var a = r.descAttempts[d.id];
      if (a && a.rating) {
        descDone += 1;
        if (a.rating === 'confident') cCnt += 1;
        else if (a.rating === 'revise') rvCnt += 1;
        else if (a.rating === 'weak') wCnt += 1;
      }
    });

    var kpis = el('div', 'shield-kpis');
    [
      { label: sub.toUpperCase() + ' MCQs', val: mcqAttempted + '/' + subMcqs.length, sub: mcqAttempted ? accPct + '% accuracy (' + mcqRight + ' right)' : 'No attempts yet' },
      { label: 'Case Scenarios', val: casesDone + '/' + subCases.length, sub: 'Complete linked MCQ sets' },
      { label: 'Descriptive Qs', val: descDone + '/' + subDesc.length, sub: cCnt + ' Conf · ' + rvCnt + ' Rev · ' + wCnt + ' Weak' },
      { label: 'Daily Streak', val: computeStreak(r.streakDates) + 'd', sub: r.history.length + ' sets logged total' },
    ].forEach(function (k) {
      var c = el('div', 'shield-kpi-card spotlight-card');
      c.appendChild(el('span', 'shield-kpi-label', k.label));
      c.appendChild(el('strong', 'shield-kpi-val num', k.val));
      c.appendChild(el('span', 'shield-kpi-sub', k.sub));
      kpis.appendChild(c);
    });
    root.appendChild(kpis);

    // 3. Active Draw Stage
    var ld = r.lastDraw && r.lastDraw.subject === sub ? r.lastDraw : null;
    if (!ld) {
      var empty = el('div', 'shield-empty');
      empty.appendChild(el('h2', 'shield-empty-title', 'Ready for ' + sub.toUpperCase() + ' Practice'));
      empty.appendChild(el('p', 'shield-empty-sub', 'Each draw gives you 1 random descriptive question with exact PDF answer crop plus either 5 standalone MCQs or 1 full case scenario — all verified with answer keys.'));
      var cta = el('button', 'ui-btn ui-btn-primary', 'Draw Random Set');
      cta.type = 'button';
      cta.addEventListener('click', function () { pickDraw(sub, mode, srcFilter, r.noRepeat); });
      empty.appendChild(cta);
      root.appendChild(empty);
    } else {
      var expBar = el('section', 'shield-card');
      var expHead = el('div', 'shield-actions-row');
      var expTitle = el('span', 'shield-tag is-accent', 'Download Current Set');
      var qPdfBtn = el('button', 'ui-btn ui-btn-ghost', 'Question PDF');
      qPdfBtn.type = 'button';
      qPdfBtn.id = 'shield-q-pdf-btn';
      qPdfBtn.addEventListener('click', function () { exportShieldPdf('question', qPdfBtn); });
      var aPdfBtn = el('button', 'ui-btn ui-btn-ghost', 'Answer Key PDF');
      aPdfBtn.type = 'button';
      aPdfBtn.id = 'shield-a-pdf-btn';
      aPdfBtn.addEventListener('click', function () { exportShieldPdf('answer', aPdfBtn); });
      var expRow = el('div', 'shield-card-head');
      expRow.style.borderBottom = '0';
      expRow.style.paddingBottom = '0';
      expHead.appendChild(expTitle);
      expHead.appendChild(el('span', 'shield-kpi-sub', 'Print-ready A4 sheets — Question paper hides all answers'));
      expRow.appendChild(expHead);
      var expBtns = el('div', 'shield-actions-row');
      expBtns.appendChild(qPdfBtn);
      expBtns.appendChild(aPdfBtn);
      expRow.appendChild(expBtns);
      expBar.appendChild(expRow);
      root.appendChild(expBar);

      if (ld.descId && descById.has(ld.descId)) {
        var dq = descById.get(ld.descId);
        var dAtt = r.descAttempts[dq.id];
        var dCard = el('section', 'shield-card spotlight-card');
        var dHead = el('div', 'shield-card-head');
        var dTitleWrap = el('div', 'shield-card-title-group');
        dTitleWrap.appendChild(el('h2', 'shield-card-title', 'Descriptive · ' + dq.label));
        dTitleWrap.appendChild(el('span', 'shield-tag is-accent', dq.source));
        if (dq.marks) dTitleWrap.appendChild(el('span', 'shield-tag', dq.marks + ' Marks'));
        if (dAtt && dAtt.rating) {
          var rtCls = dAtt.rating === 'confident' ? 'is-ok' : (dAtt.rating === 'revise' ? 'is-warn' : 'is-bad');
          dTitleWrap.appendChild(el('span', 'shield-tag ' + rtCls, RATING_LABELS[dAtt.rating]));
        }

        var dActions = el('div', 'shield-actions-row');
        var dFlagBtn = el('button', 'shield-chip-btn' + (dAtt && dAtt.flagged ? ' is-flagged' : ''), dAtt && dAtt.flagged ? 'Flagged' : 'Flag');
        dFlagBtn.type = 'button';
        dFlagBtn.addEventListener('click', function () { toggleDescFlag(dq.id); });
        dActions.appendChild(dFlagBtn);

        ['confident', 'revise', 'weak'].forEach(function (rt) {
          var rb = el('button', 'shield-chip-btn rate-' + rt + (dAtt && dAtt.rating === rt ? ' is-active' : ''), RATING_LABELS[rt]);
          rb.type = 'button';
          rb.addEventListener('click', function () { setDescRating(dq.id, rt); });
          dActions.appendChild(rb);
        });

        var revAnsBtn = el('button', 'ui-btn ui-btn-primary', ld.answerRevealed ? 'Hide Answer Key' : 'Reveal Answer Key');
        revAnsBtn.type = 'button';
        revAnsBtn.addEventListener('click', function () {
          var st = getR();
          if (st.lastDraw) {
            st.lastDraw.answerRevealed = !st.lastDraw.answerRevealed;
            saveR(st);
            rerenderKeepScroll();
          }
        });
        dActions.appendChild(revAnsBtn);

        dHead.appendChild(dTitleWrap);
        dHead.appendChild(dActions);
        dCard.appendChild(dHead);

        var qWell = el('div', 'shield-paper-well');
        dq.qImages.forEach(function (fn) { qWell.appendChild(buildMediaImg(fn, dq.label + ' Question')); });
        dCard.appendChild(qWell);

        if (ld.answerRevealed) {
          var aWrap = el('div', 'shield-answer-well');
          aWrap.appendChild(el('span', 'shield-answer-label', 'Suggested Answer Key — ' + dq.source + ' (' + dq.label + ')'));
          var aPaper = el('div', 'shield-paper-well');
          dq.aImages.forEach(function (fn) { aPaper.appendChild(buildMediaImg(fn, dq.label + ' Answer')); });
          aWrap.appendChild(aPaper);
          dCard.appendChild(aWrap);
        }
        root.appendChild(dCard);
      }

      if (ld.mcqIds && ld.mcqIds.length) {
        var mCard = el('section', 'shield-card spotlight-card');
        var mHead = el('div', 'shield-card-head');
        var mTitleWrap = el('div', 'shield-card-title-group');
        var csObj = ld.caseId ? caseById.get(ld.caseId) : null;
        mTitleWrap.appendChild(el('h2', 'shield-card-title', csObj ? 'Case Scenario MCQs' : 'Individual MCQs (' + ld.mcqIds.length + ')'));
        if (csObj) {
          mTitleWrap.appendChild(el('span', 'shield-tag is-accent', csObj.source));
          mTitleWrap.appendChild(el('span', 'shield-tag', csObj.title));
        }

        var answeredCnt = 0;
        var correctCnt = 0;
        ld.mcqIds.forEach(function (id) {
          var m = mcqById.get(id);
          if (ld.mcqAnswers && ld.mcqAnswers[id]) {
            answeredCnt += 1;
            if (m && ld.mcqAnswers[id] === m.correctOption) correctCnt += 1;
          }
        });
        mHead.appendChild(mTitleWrap);
        mHead.appendChild(el('span', 'shield-tag is-ok num', 'Score: ' + correctCnt + '/' + ld.mcqIds.length + ' (' + answeredCnt + ' answered)'));
        mCard.appendChild(mHead);

        if (csObj) {
          if (csObj.images && csObj.images.length) {
            var csWell = el('div', 'shield-paper-well');
            csObj.images.forEach(function (fn) { csWell.appendChild(buildMediaImg(fn, csObj.title)); });
            mCard.appendChild(csWell);
          } else if (csObj.text) {
            mCard.appendChild(el('div', 'shield-case-text', csObj.text));
          }
        }

        var mList = el('div', 'shield-mcq-list');
        ld.mcqIds.forEach(function (id, idx) {
          var m = mcqById.get(id);
          if (m) mList.appendChild(renderMcqCard(m, r, ld, 'MCQ ' + (idx + 1) + ' (#' + m.num + ')'));
        });
        mCard.appendChild(mList);

        var fBar = el('div', 'shield-footer-bar');
        fBar.appendChild(el('span', 'shield-kpi-sub', 'Answers & sessions auto-save to your history.'));
        var fBtns = el('div', 'shield-actions-row');
        var logBtn = el('button', 'ui-btn ui-btn-ghost', 'Log Set to History');
        logBtn.type = 'button';
        logBtn.addEventListener('click', finishAndLogSession);
        var nextBtn = el('button', 'ui-btn ui-btn-primary', 'Draw Next Set');
        nextBtn.type = 'button';
        nextBtn.addEventListener('click', function () { pickDraw(sub, mode, srcFilter, r.noRepeat); });
        fBtns.appendChild(logBtn);
        fBtns.appendChild(nextBtn);
        fBar.appendChild(fBtns);
        mCard.appendChild(fBar);

        root.appendChild(mCard);
      }
    }

    // 4. Bottom Analytics
    var bottom = el('div', 'shield-bottom-grid');

    var poolCard = el('section', 'shield-card spotlight-card');
    var pHead = el('div', 'shield-card-head');
    pHead.appendChild(el('h2', 'shield-card-title', sub.toUpperCase() + ' No-Repeat Pool'));
    if (resetArmed) {
      var cRow = el('div', 'shield-reset-confirm');
      var yesBtn = el('button', 'ui-btn ui-btn-danger', 'Confirm');
      yesBtn.type = 'button';
      yesBtn.addEventListener('click', function () { resetSubjectPool(sub); });
      var noBtn = el('button', 'ui-btn ui-btn-ghost', 'Cancel');
      noBtn.type = 'button';
      noBtn.addEventListener('click', function () { resetArmed = false; rerenderKeepScroll(); });
      cRow.appendChild(yesBtn);
      cRow.appendChild(noBtn);
      pHead.appendChild(cRow);
    } else {
      var rsBtn = el('button', 'shield-chip-btn', 'Reset Pool');
      rsBtn.type = 'button';
      rsBtn.addEventListener('click', function () { resetArmed = true; rerenderKeepScroll(); });
      pHead.appendChild(rsBtn);
    }
    poolCard.appendChild(pHead);

    var pList = el('div', 'shield-pool-list');
    var usedMSet = new Set(r.usedMcqs);
    var usedCSet = new Set(r.usedCases);
    var usedDSet = new Set(r.usedDesc);
    var indivAll = subMcqs.filter(function (m) { return m.kind === 'individual' && !m.caseId; });
    [
      { label: 'Standalone MCQs Drawn', done: indivAll.filter(function (m) { return usedMSet.has(m.id); }).length, total: indivAll.length },
      { label: 'Case Scenarios Drawn', done: subCases.filter(function (c) { return usedCSet.has(c.id); }).length, total: subCases.length },
      { label: 'Descriptive Qs Drawn', done: subDesc.filter(function (d) { return usedDSet.has(d.id); }).length, total: subDesc.length },
    ].forEach(function (row) {
      var pr = el('div', 'shield-pool-row');
      var meta = el('div', 'shield-pool-meta');
      meta.appendChild(el('span', null, row.label));
      meta.appendChild(el('span', null, row.done + ' / ' + row.total));
      var prog = document.createElement('progress');
      prog.className = 'styled-progress';
      prog.max = Math.max(1, row.total);
      prog.value = row.done;
      pr.appendChild(meta);
      pr.appendChild(prog);
      pList.appendChild(pr);
    });
    poolCard.appendChild(pList);
    bottom.appendChild(poolCard);

    var histCard = el('section', 'shield-card table-card');
    var hHead = el('div', 'shield-card-head');
    hHead.appendChild(el('h2', 'shield-card-title', 'Recent Sessions'));
    hHead.appendChild(el('span', 'shield-tag', r.history.length + ' logged'));
    histCard.appendChild(hHead);

    var wrap = el('div', 'shield-table-wrap');
    if (!r.history.length) {
      wrap.appendChild(el('p', 'shield-empty-sub', 'Answer an MCQ or rate a descriptive question and your session will auto-log here.'));
    } else {
      var tbl = el('table', 'tracker-table');
      var thead = document.createElement('thead');
      var htr = document.createElement('tr');
      ['Date', 'Subject', 'Mode', 'MCQs', 'Descriptive'].forEach(function (lbl, i) {
        htr.appendChild(el('th', i === 3 ? 'num' : null, lbl));
      });
      thead.appendChild(htr);
      tbl.appendChild(thead);
      var tb = document.createElement('tbody');
      r.history.slice(-12).reverse().forEach(function (item) {
        var tr = document.createElement('tr');
        tr.appendChild(el('td', null, item.date || '—'));
        tr.appendChild(el('td', null, item.subject.toUpperCase()));
        tr.appendChild(el('td', null, item.mcqMode === 'case' ? 'Case' : 'Indiv'));
        tr.appendChild(el('td', 'num', item.mcqCorrect + '/' + item.mcqTotal));
        tr.appendChild(el('td', null, (item.descLabel || '—') + (item.descRating ? ' · ' + RATING_LABELS[item.descRating] : '')));
        tb.appendChild(tr);
      });
      tbl.appendChild(tb);
      wrap.appendChild(tbl);
    }
    histCard.appendChild(wrap);
    bottom.appendChild(histCard);
    root.appendChild(bottom);
  }

  async function loadBank() {
    if (!isLocalServerHost()) {
      bankUnavailable = true;
      render();
      return;
    }
    try {
      var res = await fetch('/api/shield-bank', { cache: 'no-store' });
      if (!res.ok) {
        bankUnavailable = true;
        throw new Error('Shield bank endpoint returned ' + res.status);
      }
      var data = await res.json();
      indexBank(data, 'server');
    } catch (err) {
      bankError = 'Could not load local verified PDF question bank (' + (err && err.message ? err.message : 'offline') + '). Run CA Final Crack it !! v1.exe inside its folder alongside data\\shield_bank.json.';
    }
    render();
  }

  function wireDialog() {
    var closeBtn = document.getElementById('shield-review-close');
    var dialog = document.getElementById('shield-review-dialog');
    if (closeBtn && dialog) {
      closeBtn.addEventListener('click', function () { dialog.close(); });
    }
  }

  window.CA_SHIELD_REFRESH = function () { render(); };

  function boot() {
    wireDialog();
    render();
    loadBank();
    if (window.CA_APP_BRIDGE && typeof window.CA_APP_BRIDGE.onStateReady === 'function') {
      window.CA_APP_BRIDGE.onStateReady(function () { render(); });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
