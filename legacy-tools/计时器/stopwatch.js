(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const pad = n => String(n).padStart(2, '0');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const sessionKey = 'edu.stopwatch.v1';
  const options = ['precision', 'sound', 'awake'];
  const fresh = () => ({ elapsed: 0, started: null, laps: [] });
  let timer = fresh();
  let countingDown = location.hash === '#countdown';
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

  function showDigits(element, value, rolling = timer.started !== null) {
    if (element.childElementCount !== value.length) {
      element.replaceChildren(...Array.from(value, () => document.createElement('span')));
    }
    for (let i = 0; i < value.length; i++) {
      const digit = element.children[i];
      if (digit.textContent === value[i]) continue;
      if (digit.textContent && rolling) animate(digit);
      digit.textContent = value[i];
    }
  }

  let lastSecond;
  function startPaint() {
    cancelAnimationFrame(frame);
    paint();
  }

  function paint() {
    if (down.end !== null && !left()) checkAlarm();
    if (countingDown || down.end !== null) paintDown(left());
    if (!countingDown) paintUp();
    const visibleRunning = countingDown ? down.end !== null : timer.started !== null;
    if (visibleRunning || (down.end !== null && $('tick').checked)) {
      frame = requestAnimationFrame(paint);
    }
  }

  function paintUp() {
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
  }

  function animate(element) {
    if (!reduced.matches) element.animate([
      { transform: 'translateY(.13em)', opacity: .54 }, { transform: 'translateY(0)', opacity: 1 }
    ], { duration: 185, easing: 'ease-out' });
  }

  function unlockAudio() {
    if (!window.AudioContext) return false;
    audio ??= new AudioContext();
    if (audio.state === 'suspended') audio.resume().catch(() => {});
    return true;
  }

  function tone(hz, duration, peak, delay = 0, type = 'sine', endHz) {
    const note = audio.createOscillator();
    const gain = audio.createGain();
    const time = audio.currentTime + delay;
    note.type = type;
    note.frequency.setValueAtTime(hz, time);
    if (endHz) note.frequency.exponentialRampToValueAtTime(endHz, time + duration);
    gain.gain.setValueAtTime(.0001, time);
    gain.gain.exponentialRampToValueAtTime(Math.max(.0001, peak), time + .01);
    gain.gain.exponentialRampToValueAtTime(.0001, time + duration);
    note.connect(gain).connect(audio.destination);
    note.start(time);
    note.stop(time + duration + .01);
  }

  function beep(frequency) {
    if ($('sound').checked && unlockAudio()) tone(frequency, .2, .1);
  }

  $('wakeOption').hidden = !navigator.wakeLock;
  const needsWakeLock = () => $('awake').checked && (timer.started !== null || down.end !== null) && !document.hidden;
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
    $('stopwatch').dataset.mode = mode;
    $('upTab').classList.toggle('live', running);
    $('statusText').textContent = { idle: '准备就绪', running: '计时中', paused: '已暂停' }[mode];
    $('toggleBtn').querySelector('span').textContent = { idle: '开始', running: '暂停', paused: '继续' }[mode];
    $('toggleBtn').querySelector('use').setAttribute('href', running ? '#pause' : '#play');
    $('lapBtn').disabled = !running && timer.elapsed <= (timer.laps.at(-1) || 0);
    $('resetBtn').disabled = mode === 'idle';
    $('fraction').hidden = $('downFraction').hidden = !$('precision').checked;
    startPaint();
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
    clearTimeout(alarmTimeout);
    wakeLock?.release();
    wakeLock = null;
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) { updateDown(); refresh(); }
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
      if (key === 'awake') saveSettings();
      refresh();
    };
  }

  // Each clock owns its timestamps. Switching only changes the visible face.
  const MAX = (100 * 3600 - 1) * 1000; // 99:59:59
  const configKey = 'tt-class-timer-v1';
  const downKey = 'edu.countdown.v1';
  const down = { total: 300000, planned: 300000, remaining: 300000, end: null };
  const validTime = ms => Number.isFinite(ms) && ms >= 1000 && ms <= MAX;
  let volume = .6;
  try {
    const cfg = JSON.parse(localStorage.getItem(configKey)) || {};
    if (validTime(cfg.total)) down.total = down.planned = down.remaining = cfg.total;
    if (typeof cfg.task === 'string') $('task').value = cfg.task.slice(0, 24);
    if ([...$('alarm').options].some(option => option.value === cfg.sound)) $('alarm').value = cfg.sound;
    if (Number.isFinite(cfg.volume)) volume = Math.min(1, Math.max(0, cfg.volume));
    $('tick').checked = !!cfg.tick;
    $('notify').checked = !!cfg.notify && window.Notification?.permission === 'granted';
    if (localStorage.getItem('edu.stopwatch.awake') === null && typeof cfg.wake === 'boolean') $('awake').checked = cfg.wake;
    const saved = JSON.parse(sessionStorage.getItem(downKey));
    if (saved && validTime(saved.total) && validTime(saved.planned) && Number.isFinite(saved.remaining)
        && saved.remaining >= 0 && saved.remaining <= saved.planned && (saved.end === null || Number.isFinite(saved.end))) {
      Object.assign(down, saved);
    }
  } catch { /* Use defaults when storage is unavailable. */ }

  function saveSettings() {
    $('taskName').textContent = $('task').value.trim();
    $('taskName').hidden = !$('taskName').textContent;
    $('previewSound').disabled = $('alarm').value === 'none';
    try {
      localStorage.setItem(configKey, JSON.stringify({
        task: $('task').value, sound: $('alarm').value, volume, tick: $('tick').checked,
        notify: $('notify').checked, wake: $('awake').checked, total: down.total
      }));
    } catch { /* Settings still apply to this page. */ }
  }

  function ring() {
    const sound = $('alarm').value;
    if (sound === 'none' || !unlockAudio()) return;
    const notes = {
      bell: [660, 1822, 3564], chime: [1046, 1318, 1568], wave: [988, 740, 988, 740],
      drop: [1500, 1000], digital: [1200, 1200, 1200]
    };
    notes[sound].forEach((hz, i) => {
      if (sound === 'bell') tone(hz, 2.4 - i * .55, volume * .5 / (i + 1));
      if (sound === 'chime') tone(hz, .9, volume * .42, i * .17);
      if (sound === 'wave') tone(hz, .12, volume * .4, i * .15, 'triangle');
      if (sound === 'drop') tone(hz, .2, volume * .5, i * .16, 'sine', 420);
      if (sound === 'digital') tone(hz, .1, volume * .28, i * .19, 'square');
    });
  }
  $('previewSound').onclick = ring;
  $('task').oninput = () => {
    saveSettings();
    lastReading = null;
    paintDown(left());
  };
  $('alarm').onchange = $('tick').onchange = saveSettings;
  $('notifyOption').hidden = !window.Notification;
  $('notify').onchange = async () => {
    $('notifyError').hidden = true;
    if ($('notify').checked) {
      try { await Notification.requestPermission(); } catch { /* Unsupported on some mobile browsers. */ }
      $('notify').checked = Notification.permission === 'granted';
      $('notifyError').hidden = $('notify').checked;
    }
    saveSettings();
  };

  const timeText = ms => clockParts(ms).slice(0, 3).join(':');
  const left = () => down.end === null ? down.remaining : Math.max(0, Math.min(down.planned, down.end - Date.now()));
  const downMode = () => down.end !== null ? 'running' : !down.remaining ? 'done' :
    down.remaining === down.planned ? 'idle' : 'paused';
  const presets = [30, 60, 120, 180, 300, 480, 600, 900, 1200];
  for (const [index, seconds] of presets.entries()) {
    const button = document.createElement('button');
    button.style.setProperty('--index', index);
    button.textContent = seconds < 60 ? seconds + ' 秒' : seconds / 60 + ' 分';
    button.onclick = () => chooseTime(seconds * 1000);
    $('presets').append(button);
  }

  let alarmTimeout, previousSecond, lastReading, lastUsed;
  function updateDown() {
    clearTimeout(alarmTimeout);
    const mode = downMode();
    const running = mode === 'running';
    if (running) alarmTimeout = setTimeout(checkAlarm, left());
    try { sessionStorage.setItem(downKey, JSON.stringify(down)); } catch { /* Optional */ }
    $('downFace').dataset.mode = mode;
    $('downTab').classList.toggle('live', running);
    $('downStatus').textContent = { idle: '准备就绪', running: '倒计时中', paused: '已暂停', done: '时间到' }[mode];
    $('downToggle').querySelector('span').textContent = { idle: '开始', running: '暂停', paused: '继续', done: '再来一次' }[mode];
    $('downToggle').querySelector('use').setAttribute('href', running ? '#pause' : '#play');
    $('downReset').disabled = mode === 'idle';
    $('customBtn').disabled = running;
    $('addMinute').disabled = (mode === 'idle' || mode === 'done' ? down.total : down.planned) >= MAX;
    $('downFraction').hidden = !$('precision').checked;
    $('total').textContent = '总时长 ' + timeText(down.planned);
    Array.from($('presets').children).forEach((btn, i) => {
      btn.disabled = running;
      btn.setAttribute('aria-pressed', presets[i] * 1000 === down.planned);
    });
    previousSecond = Math.ceil(left() / 1000);
    lastReading = null;
    paintDown(left());
    syncWakeLock();
  }

  function paintDown(ms) {
    const remaining = Math.ceil(ms / 1000);
    if (remaining !== previousSecond) {
      if (down.end !== null && remaining <= 10 && remaining > 0 && $('tick').checked && unlockAudio()) {
        tone(1760, .05, volume * .16, 0, 'triangle');
      }
      previousSecond = remaining;
    }
    if (!countingDown && down.end !== null) return;
    const precise = $('precision').checked;
    const value = precise ? Math.ceil(ms / 10) * 10 : remaining * 1000;
    const seconds = Math.floor(value / 1000);
    if (lastReading !== seconds) {
      const [h, m, s] = clockParts(value);
      showDigits($('downHours'), h, down.end !== null);
      showDigits($('downMinutes'), m, down.end !== null);
      showDigits($('downSeconds'), s, down.end !== null);
      if (countingDown) document.title = timeText(value) + ' · ' + ($('task').value.trim() || '倒计时');
      lastReading = seconds;
    }
    const used = Math.floor((down.planned - ms) / 1000);
    if (used !== lastUsed) {
      $('used').textContent = '已用 ' + timeText(used * 1000);
      lastUsed = used;
    }
    if (precise) $('downFraction').textContent = '.' + pad(value / 10 % 100);
    const ratio = ms / down.planned;
    const phase = ms && ratio <= .1 ? 'urgent' : ms && ratio <= .25 ? 'warning' : '';
    if ($('downFace').dataset.phase !== phase) $('downFace').dataset.phase = phase;
    $('fill').style.setProperty('--remaining', (reduced.matches ? remaining * 1000 / down.planned : ratio) * 100 + '%');
  }

  // The timeout also covers tabs where requestAnimationFrame is suspended.
  function checkAlarm() {
    if (down.end === null) return;
    if (left() > 0) {
      clearTimeout(alarmTimeout);
      alarmTimeout = setTimeout(checkAlarm, left());
      return;
    }
    down.end = null;
    down.remaining = 0;
    updateDown();
    $('finished').hidden = countingDown;
    if (countingDown) animate($('downDisplay'));
    ring();
    navigator.vibrate?.([180, 90, 180]);
    if ($('notify').checked && window.Notification?.permission === 'granted') {
      try {
        new Notification('时间到', { body: $('task').value || '课堂倒计时', tag: 'tt-class-timer' });
      } catch { /* The in-page alert is always available. */ }
    }
  }
  $('dismiss').onclick = () => { $('finished').hidden = true; };
  $('viewDown').onclick = () => switchClock(true);

  function chooseTime(ms) {
    if (down.end !== null) return;
    down.total = down.planned = down.remaining = Math.max(1000, Math.min(MAX, ms));
    saveSettings();
    updateDown();
    animate($('downDisplay'));
  }
  function adjust(ms) {
    if (downMode() === 'idle' || downMode() === 'done') return chooseTime(down.total + ms);
    const delta = Math.min(MAX - down.planned, Math.max(ms, 1000 - left(), 1000 - down.planned));
    if (ms < 0 && delta >= 0) return;
    down.remaining = left() + delta;
    down.planned += delta;
    if (down.end !== null) down.end += delta;
    updateDown();
  }
  $('addMinute').onclick = () => adjust(60000);
  $('downToggle').onclick = () => {
    if (down.end === null) {
      if (!down.remaining) down.remaining = down.planned = down.total;
      down.end = Date.now() + down.remaining;
      unlockAudio();
    } else {
      if (!left()) return checkAlarm();
      down.remaining = left();
      down.end = null;
    }
    updateDown();
    startPaint();
    beep(down.end === null ? 440 : 660);
  };
  $('downReset').onclick = () => {
    down.end = null;
    down.planned = down.remaining = down.total;
    updateDown();
    beep(330);
  };

  // Each column wraps independently. Minute and second tens run from 0 to 5.
  const fields = [];
  const hint = $('rangeHint').textContent;
  const placeSeconds = [36000, 3600, 600, 60, 10, 1];
  const limit = i => i === 2 || i === 4 ? 6 : 10;
  const fieldTime = () => fields.reduce((sum, field, i) =>
    sum + Number(field.value) * placeSeconds[i] * 1000, 0);

  function validateFields() {
    const invalid = fields.some((field, i) => !/^\d$/.test(field.value) || Number(field.value) >= limit(i));
    const message = invalid ? '分和秒的十位只能填 0 到 5' : !fieldTime() ? '请至少设置 1 秒' : '';
    $('rangeHint').textContent = message || hint;
    $('rangeHint').classList.toggle('invalid', !!message);
    $('durationForm').querySelector('.confirm').disabled = !!message;
    return !message;
  }

  function setFields(digits) {
    fields.forEach((field, i) => { field.value = digits[i]; });
    validateFields();
  }

  function focusDigit(field) {
    field.focus({ preventScroll: true });
    field.select();
  }

  for (const pair of document.querySelectorAll('#duration .pair')) {
    for (const place of ['十位', '个位']) {
      const column = $('digitTemplate').content.firstElementChild.cloneNode(true);
      const field = column.querySelector('input');
      const i = fields.length;
      const label = pair.dataset.unit + place;
      fields.push(field);
      field.setAttribute('aria-label', label);
      const step = delta => {
        field.value = (Number(field.value) + delta + limit(i)) % limit(i);
        validateFields();
        animate(field);
        if (document.activeElement === field) field.select();
      };
      for (const button of column.querySelectorAll('button')) {
        const delta = Number(button.dataset.step);
        button.setAttribute('aria-label', (delta > 0 ? '增加' : '减少') + label);
        button.onclick = () => step(delta);
      }
      field.onfocus = field.onclick = () => field.select();
      field.onkeydown = event => {
        const key = event.key;
        if (key === 'ArrowUp' || key === 'ArrowDown') {
          event.preventDefault();
          step(key === 'ArrowUp' ? 1 : -1);
        } else if (key === 'ArrowLeft' || key === 'ArrowRight' || key === 'Backspace') {
          event.preventDefault();
          if (key === 'Backspace') {
            field.value = 0;
            validateFields();
          }
          focusDigit(fields[i + (key === 'ArrowRight' ? 1 : -1)] || field);
        }
      };
      field.oninput = () => {
        field.value = field.value.replace(/[^0-9]/g, '') || '0';
        validateFields();
        if (+field.value >= limit(i)) field.select();
        else focusDigit(fields[i + 1] || field);
      };
      pair.append(column);
    }
  }
  $('durationForm').onpaste = event => {
    const text = event.clipboardData.getData('text').trim();
    if (/^\d$/.test(text)) return;
    event.preventDefault();
    if (!/^(?:\d{6}|\d{2}[:：]\d{2}[:：]\d{2})$/.test(text)) return;
    setFields(text.replace(/[:：]/g, ''));
  };
  $('clearDuration').onclick = () => setFields('000000');
  $('customBtn').onclick = () => {
    setFields(timeText(down.total).replaceAll(':', ''));
    $('duration').showModal();
  };
  $('downDisplay').onclick = () => $('customBtn').click();
  $('durationForm').onsubmit = event => {
    event.preventDefault();
    if (!validateFields()) return;
    chooseTime(fieldTime());
    $('duration').close();
  };
  $('cancelDuration').onclick = () => $('duration').close();

  let resizeAnimation;
  function switchClock(next, writeHash = true) {
    const stage = $('stage');
    const before = stage.getBoundingClientRect().height;
    resizeAnimation?.cancel();
    countingDown = next;
    document.body.dataset.clock = next ? 'down' : 'up';
    $('stopwatch').inert = next;
    $('downFace').inert = !next;
    $('upTab').setAttribute('aria-pressed', !next);
    $('downTab').setAttribute('aria-pressed', next);
    $('downOptions').hidden = !next;
    if (next) {
      $('finished').hidden = true;
      dismissUndo();
      lastReading = null;
    } else lastSecond = null;
    startPaint();
    const after = stage.getBoundingClientRect().height;
    if (writeHash) history.replaceState(null, '', next ? '#countdown' : location.pathname + location.search);
    if (!reduced.matches && document.body.classList.contains('motion') && before !== after) {
      resizeAnimation = stage.animate({ height: [before + 'px', after + 'px'] }, { duration: 550, easing: 'cubic-bezier(.22,.8,.18,1)' });
    }
  }
  $('upTab').onclick = () => { if (countingDown) switchClock(false); };
  $('downTab').onclick = () => { if (!countingDown) switchClock(true); };
  window.addEventListener('hashchange', () => switchClock(location.hash === '#countdown', false));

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
    if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || $('settings').open || $('duration').open) return;
    if (event.code === 'Escape' && !document.fullscreenElement) focusMode(false);
    if (event.code === 'KeyM' || (event.target.closest('#modes') && ['ArrowLeft','ArrowRight'].includes(event.code))) {
      event.preventDefault();
      if (event.repeat) return;
      switchClock(event.code === 'KeyM' ? !countingDown : event.code === 'ArrowRight');
      $(countingDown ? 'downTab' : 'upTab').focus({ preventScroll: true });
      return;
    }
    if (countingDown && ['ArrowUp', 'ArrowDown'].includes(event.code)) {
      event.preventDefault();
      adjust((event.code === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10000 : 60000));
      return;
    }
    const toggle = countingDown ? 'downToggle' : 'toggleBtn';
    const action = { Space: toggle, KeyK: toggle, KeyL: !countingDown && 'lapBtn',
      KeyR: countingDown ? 'downReset' : 'resetBtn', KeyF: 'fullscreenBtn' }[event.code];
    if (!action) return;
    event.preventDefault();
    if (!event.repeat) $(action).click();
  });

  saveSettings();
  updateDown();
  refresh();
  renderLaps();
  switchClock(countingDown, false);
  requestAnimationFrame(() => document.body.classList.add('motion'));
})();
