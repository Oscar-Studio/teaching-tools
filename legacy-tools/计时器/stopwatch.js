(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const pad = n => String(n).padStart(2, '0');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const sessionKey = 'edu.stopwatch.v1';
  const options = ['precision', 'sound', 'awake'];
  const fresh = () => ({ elapsed: 0, started: null, laps: [] });
  let timer = fresh();
  let previous, undoTimeout, frame, audio, wakeLock;
  const showTheme = mode => { $('tt-sh-theme-btn').dataset.mode = mode; };
  document.documentElement.addEventListener('themechange', e => showTheme(e.detail.mode));
  showTheme('system');

  try {
    showTheme(localStorage.getItem('oscar-theme') || 'system');
    const saved = JSON.parse(sessionStorage.getItem(sessionKey));
    if (saved && Number.isFinite(saved.elapsed) && Array.isArray(saved.laps)) timer = saved;
    for (const key of options) {
      const value = localStorage.getItem('edu.stopwatch.' + key);
      if (value !== null) $(key).checked = value === 'true';
    }
  } catch { /* Private browsing can disable storage. */ }

  // A frame only paints the clock. Tab throttling never drops elapsed time.
  function elapsed() {
    return timer.elapsed + (timer.started === null ? 0 : Math.max(0, Date.now() - timer.started));
  }

  const clockParts = ms => [
    Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60,
    Math.floor(ms / 1000) % 60, Math.floor(ms / 10) % 100
  ].map(pad);

  function format(ms) {
    const [h, m, s, cs] = clockParts(ms);
    return h + ':' + m + ':' + s + '.' + cs;
  }

  // One repeated minute, with half a viewport of extra ticks at either end.
  for (let i = -40; i <= 160; i++) {
    const tick = document.createElement('i');
    tick.className = 'tick' + (i % 10 === 0 ? ' major' : i % 2 === 0 ? ' half' : '');
    tick.style.left = (i / 80 * 100) + '%';
    if (i % 10 === 0) {
      const number = document.createElement('span');
      number.textContent = pad((i / 2 + 60) % 60);
      tick.append(number);
    }
    $('ticks').append(tick);
  }

  function showDigits(element, value) {
    if (element.childElementCount !== value.length) {
      element.replaceChildren(...Array.from(value, () => document.createElement('span')));
    }
    for (let i = 0; i < value.length; i++) {
      const digit = element.children[i];
      if (digit.textContent === value[i]) continue;
      if (digit.textContent && timer.started !== null) animate(digit);
      digit.textContent = value[i];
    }
  }

  let lastSecond;
  function paint() {
    const ms = elapsed();
    const seconds = Math.floor(ms / 1000);
    if (lastSecond !== seconds) {
      const [h, m, s] = clockParts(ms);
      showDigits($('hours'), h);
      showDigits($('minutes'), m);
      showDigits($('seconds'), s);
      $('timerDisplay').style.setProperty('--fit', 8 / (6 + h.length));
      document.title = h + ':' + m + ':' + s + ' · 正计时器';
      lastSecond = seconds;
    }
    if ($('precision').checked) $('fraction').textContent = '.' + pad(Math.floor(ms / 10) % 100);
    const offset = reduced.matches ? seconds % 60 : (ms % 60000) / 1000;
    $('ticks').style.transform = 'translate3d(' + (-2.5 * offset) + '%,0,0)';
    if (timer.started !== null) frame = requestAnimationFrame(paint);
  }

  function animate(element) {
    if (!reduced.matches) element.animate([
      { transform: 'translateY(.13em)', opacity: .54 }, { transform: 'translateY(0)', opacity: 1 }
    ], { duration: 185, easing: 'ease-out' });
  }

  function beep(frequency) {
    if (!$('sound').checked || !window.AudioContext) return;
    audio ??= new AudioContext();
    if (audio.state === 'suspended') audio.resume().catch(() => {});
    const note = audio.createOscillator();
    const volume = audio.createGain();
    note.frequency.value = frequency;
    volume.gain.setValueAtTime(.0001, audio.currentTime);
    volume.gain.exponentialRampToValueAtTime(.1, audio.currentTime + .008);
    volume.gain.exponentialRampToValueAtTime(.0001, audio.currentTime + .2);
    note.connect(volume).connect(audio.destination);
    note.start();
    note.stop(audio.currentTime + .21);
  }

  $('wakeOption').hidden = !navigator.wakeLock;
  const needsWakeLock = () => $('awake').checked && timer.started !== null && !document.hidden;
  async function syncWakeLock() {
    if (!navigator.wakeLock) return;
    $('wakeError').hidden = true;
    if (!needsWakeLock()) {
      wakeLock?.release();
      wakeLock = null;
    } else if (!wakeLock || wakeLock.released) {
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (!needsWakeLock() || (wakeLock && !wakeLock.released)) lock.release();
        else wakeLock = lock;
      } catch {
        $('wakeError').hidden = false;
      }
    }
  }
  document.addEventListener('visibilitychange', syncWakeLock);

  function refresh() {
    try { sessionStorage.setItem(sessionKey, JSON.stringify(timer)); } catch { /* In-memory timing still works. */ }
    const running = timer.started !== null;
    const mode = running ? 'running' : timer.elapsed || timer.laps.length ? 'paused' : 'idle';
    document.body.dataset.mode = mode;
    $('statusText').textContent = { idle: '准备就绪', running: '计时中', paused: '已暂停' }[mode];
    $('toggleBtn').querySelector('span').textContent = { idle: '开始', running: '暂停', paused: '继续' }[mode];
    $('toggleBtn').querySelector('use').setAttribute('href', running ? '#pause' : '#play');
    $('lapBtn').disabled = !running && timer.elapsed <= (timer.laps.at(-1) || 0);
    $('resetBtn').disabled = mode === 'idle';
    $('fraction').hidden = !$('precision').checked;
    cancelAnimationFrame(frame);
    paint();
    syncWakeLock();
  }

  function dismissUndo() {
    clearTimeout(undoTimeout);
    previous = null;
    $('notice').hidden = true;
  }

  $('toggleBtn').onclick = () => {
    dismissUndo();
    if (timer.started === null) {
      timer.started = Date.now();
    } else {
      timer.elapsed = elapsed();
      timer.started = null;
    }
    refresh();
    animate($('toggleBtn').querySelector('svg'));
    beep(timer.started === null ? 440 : 660);
  };

  // Round down cumulative readings before subtraction so exported splits add up.
  const reading = ms => Math.floor(ms / 10) * 10;
  const duration = i => reading(timer.laps[i]) - reading(timer.laps[i - 1] || 0);

  function renderLaps() {
    const { laps } = timer;
    $('count').textContent = laps.length;
    $('exportBtn').disabled = !laps.length;
    document.querySelector('.empty').hidden = !!laps.length;
    document.querySelector('.results').hidden = !laps.length;
    $('split').hidden = !laps.length;
    $('laps').replaceChildren();
    if (!laps.length) return;

    $('split').textContent = '第 ' + laps.length + ' 圈　' + format(duration(laps.length - 1));
    $('average').textContent = format(laps.at(-1) / laps.length);
    const splits = laps.map((_, i) => duration(i));
    const min = splits.reduce((a, b) => Math.min(a, b));
    const max = splits.reduce((a, b) => Math.max(a, b));
    const rows = document.createDocumentFragment();
    for (let i = laps.length - 1; i >= 0; i--) {
      const row = document.createElement('tr');
      const index = row.insertCell();
      index.textContent = pad(i + 1);
      if (min !== max && (splits[i] === min || splits[i] === max)) {
        const fast = splits[i] === min;
        row.className = fast ? 'fast' : 'slow';
        const badge = document.createElement('small');
        badge.textContent = fast ? '最快' : '最慢';
        index.append(badge);
      }
      row.insertCell().textContent = format(splits[i]);
      row.insertCell().textContent = format(laps[i]);
      rows.append(row);
    }
    $('laps').append(rows);
    document.querySelector('.table-wrap').scrollTop = 0;
  }

  $('lapBtn').onclick = () => {
    const ms = elapsed();
    if (ms <= (timer.laps.at(-1) || 0)) return;
    timer.laps.push(ms);
    refresh();
    renderLaps();
    animate($('count'));
    animate(document.body.classList.contains('focus') ? $('split') : $('laps').firstChild);
    beep(880);
  };

  window.addEventListener('pagehide', () => {
    cancelAnimationFrame(frame);
    dismissUndo();
    wakeLock?.release();
    wakeLock = null;
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) refresh();
  });

  $('resetBtn').onclick = () => {
    previous = timer;
    timer = fresh();
    refresh();
    renderLaps();
    $('notice').hidden = false;
    undoTimeout = setTimeout(dismissUndo, 6000);
    beep(330);
  };
  $('undoBtn').onclick = () => {
    timer = previous;
    dismissUndo();
    refresh();
    renderLaps();
  };
  $('collapseBtn').onclick = () => {
    const collapsed = !$('details').hidden;
    $('details').hidden = collapsed;
    $('collapseBtn').setAttribute('aria-expanded', String(!collapsed));
    $('collapseBtn').setAttribute('aria-label', collapsed ? '展开计次记录' : '收起计次记录');
  };
  $('exportBtn').onclick = () => {
    const csv = ['圈次,单圈用时,累计用时', ...timer.laps.map((ms, i) =>
      [i + 1, format(duration(i)), format(ms)].join(',')
    )].join('\r\n');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    link.download = '计次记录-' + Date.now() + '.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };

  $('settingsBtn').onclick = () => $('settings').showModal();
  $('closeBtn').onclick = () => $('settings').close();
  for (const key of options) {
    $(key).onchange = () => {
      try { localStorage.setItem('edu.stopwatch.' + key, $(key).checked); } catch { /* Optional */ }
      if (key === 'sound') beep(660);
      refresh();
    };
  }

  function focusMode(on) {
    document.body.classList.toggle('focus', on);
    $('fullscreenBtn').querySelector('use').setAttribute('href', on ? '#shrink' : '#expand');
    const label = on ? '退出全屏' : '全屏';
    $('fullscreenBtn').setAttribute('aria-label', label);
    $('fullscreenBtn').title = label + ' (F)';
  }
  $('fullscreenBtn').onclick = async () => {
    if (document.fullscreenElement) return document.exitFullscreen();
    const on = !document.body.classList.contains('focus');
    focusMode(on);
    if (on && document.fullscreenEnabled) {
      try { await document.documentElement.requestFullscreen(); } catch { /* Keep the in-page focus view. */ }
    }
  };
  document.addEventListener('fullscreenchange', () => focusMode(!!document.fullscreenElement));
  document.addEventListener('keydown', event => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || $('settings').open) return;
    if (event.code === 'Escape' && !document.fullscreenElement) focusMode(false);
    const action = { Space: 'toggleBtn', KeyL: 'lapBtn', KeyR: 'resetBtn', KeyF: 'fullscreenBtn' }[event.code];
    if (!action) return;
    event.preventDefault();
    if (!event.repeat) $(action).click();
  });

  refresh();
  renderLaps();
})();
