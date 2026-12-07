import {
  applyOperation, calculateExpression, displayExpression, formatNumber,
  maxExpressionLength, normalizeExpression, operandAtEnd,
} from './calculator-core.js';

const byId = id => document.getElementById(id);
const input = byId('expression');
const output = byId('result');
const workspace = byId('workspace');
const controls = byId('controls');
const keyboardButton = byId('keyboard');
const historyToggle = byId('history-toggle');
const historyPanel = byId('history-panel');
const historyList = byId('history-list');
const historyLimit = 50;
const storageKey = 'edu-scientific-calculator';
const angles = ['DEG', 'RAD', 'GRAD'];
const compact = matchMedia('(max-width: 760px)');
const touch = matchMedia('(pointer: coarse)').matches;

const layers = [
  [
    ['sin', '正弦', 'unary', 'sin'], ['cos', '余弦', 'unary', 'cos'], ['tan', '正切', 'unary', 'tan'],
    ['log', '常用对数', 'unary', 'log'], ['ln', '自然对数', 'unary', 'ln'],
    ['x²', '平方', 'postfix', '²'], ['√x', '平方根', 'unary', '√'], ['xʸ', '乘方', 'insert', '^'],
    ['1/x', '倒数', 'unary', 'recip'], ['|x|', '绝对值', 'unary', 'abs'], ['n!', '阶乘', 'postfix', '!'],
    ['←', '光标向左', 'move', '-1'], ['→', '光标向右', 'move', '1'],
  ],
  [
    ['sin⁻¹', '反正弦', 'unary', 'asin'], ['cos⁻¹', '反余弦', 'unary', 'acos'], ['tan⁻¹', '反正切', 'unary', 'atan'],
    ['10ˣ', '10 的幂', 'unary', 'pow10'], ['eˣ', 'e 的幂', 'unary', 'exp'],
    ['x³', '立方', 'postfix', '³'], ['∛x', '立方根', 'unary', '∛'], ['root', '任意次根 · root(被开方数, 次数)', 'call', 'root'],
    ['2ˣ', '2 的幂', 'unary', 'pow2'], ['⌊x⌋', '向下取整', 'unary', 'floor'], ['⌈x⌉', '向上取整', 'unary', 'ceil'],
    ['nCr', '组合 · nCr(n, r)', 'call', 'nCr'], ['nPr', '排列 · nPr(n, r)', 'call', 'nPr'],
  ],
];

function readStorage() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    return saved && typeof saved === 'object' ? saved : {};
  } catch {
    return {};
  }
}

const saved = readStorage();
let history = Array.isArray(saved.history) ? saved.history.filter(entry =>
  entry && typeof entry.expression === 'string' && entry.expression.length <= maxExpressionLength * 2
  && Number.isFinite(entry.value) && angles.includes(entry.angle),
).slice(0, historyLimit) : [];
let angle = angles.includes(saved.angle) ? saved.angle : 'DEG';
let scientific = saved.scientific === true;
let memory = Number.isFinite(saved.memory) ? saved.memory : null;
let lastAnswer = Number.isFinite(saved.answer) ? saved.answer : null;
let expressionAnswer = lastAnswer;
let paired = new Set();
let settled = null;
let current = null;
let message = '';
let invalid = false;
let second = false;
let virtualKeyboard = false;
let historyChoice = null;
let nativeEdit;
const undo = [];
const redo = [];

function save() {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ history, angle, scientific, memory, answer: lastAnswer }));
  } catch {
    // The current session still works when browser storage is unavailable.
  }
}

function previousResultExpression(value) {
  const text = formatNumber(value);
  if (Number(text) !== value) return 'Ans';
  return displayExpression(value < 0 ? `(${text})` : text);
}

function render() {
  let source = input.value.trimEnd();
  let softCount = 0;
  while (source.endsWith(')') && paired.has(source.length - 1)) {
    softCount++;
    source = source.slice(0, -1).trimEnd();
  }
  let problem;
  current = settled;
  if (!settled && source.trim()) {
    try {
      current = calculateExpression(source, { angle, ans: expressionAnswer });
    } catch (error) {
      problem = error;
    }
  }

  const missing = current?.autoClosed ?? Math.max(0, [...source].reduce(
    (depth, char) => depth + (char === '(' ? 1 : char === ')' ? -1 : 0), 0,
  ));
  byId('brackets').textContent = !settled && missing ? (
    missing > softCount ? `等号补齐 ${missing - softCount} 个右括号` : `已配对 ${softCount} 个右括号`
  ) : '';

  byId('result-label').textContent = current && !settled ? '预览' : '结果';
  const number = current ? formatNumber(current.value, scientific) : input.value.trim() ? '—' : '0';
  if (output.value !== number) {
    output.value = number;
    output.scrollLeft = output.scrollWidth;
  }
  output.toggleAttribute('data-compact', number.length > 14);
  const feedback = message || (problem && !problem.incomplete ? problem.message : '');
  if (byId('feedback').textContent !== feedback) byId('feedback').textContent = feedback;
  input.setAttribute('aria-invalid', String(invalid || !!(problem && !problem.incomplete)));
  byId('copy').disabled = current === null;
  byId('speak').disabled = !input.value.trim();

  controls.querySelectorAll('[data-angle]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.angle === angle));
  });
  byId('scientific-format').setAttribute('aria-pressed', String(scientific));
  const memoryLabel = memory === null ? '' : `M  ${formatNumber(memory, scientific)}`;
  byId('memory-value').textContent = memoryLabel;
  byId('memory-value').title = memoryLabel;
  for (const action of ['clear', 'recall']) {
    controls.querySelector(`[data-action="memory-${action}"]`).disabled = memory === null;
  }
}

function renderLayer() {
  controls.querySelectorAll('[data-layer-key]').forEach(button => {
    const [label, description, action, value] = layers[Number(second)][Number(button.dataset.layerKey)];
    button.textContent = label;
    button.title = description;
    button.setAttribute('aria-label', `${label} ${description}`);
    button.dataset.action = action;
    button.dataset.value = value;
  });
  controls.querySelector('[data-action="shift"]').setAttribute('aria-pressed', String(second));
}

function setHistoryVisibility(open) {
  historyPanel.hidden = !open;
  historyToggle.setAttribute('aria-expanded', String(open));
  workspace.classList.toggle('history-open', open);
}

function renderHistory() {
  byId('history-empty').hidden = history.length > 0;
  byId('clear-history').disabled = history.length === 0;
  historyList.replaceChildren(...history.map((entry, index) => {
    const li = document.createElement('li');
    const button = document.createElement('button');
    const units = document.createElement('span');
    const expression = document.createElement('span');
    const result = document.createElement('span');
    button.type = 'button';
    button.className = 'history-entry';
    button.dataset.index = index;
    units.className = 'history-angle';
    units.textContent = entry.angle;
    expression.className = 'history-expression';
    expression.textContent = displayExpression(entry.expression) + ' =';
    result.className = 'history-number';
    result.textContent = formatNumber(entry.value, scientific);
    button.append(units, expression, result);
    li.append(button);
    return li;
  }));
}

function select(start, end = start) {
  input.focus({ preventScroll: true });
  input.setSelectionRange(start, end);
  if (end === input.value.length) input.scrollLeft = input.scrollWidth;
}

function snapshot() {
  return {
    value: input.value, start: input.selectionStart, end: input.selectionEnd,
    paired: [...paired], settled, expressionAnswer, angle,
  };
}

function remember(before = snapshot()) {
  undo.push(before);
  if (undo.length > 100) undo.shift();
  redo.length = 0;
}

function stepEdit(backward) {
  const from = backward ? undo : redo;
  const to = backward ? redo : undo;
  const previous = from.pop();
  if (!previous) return;
  to.push(snapshot());
  input.value = previous.value;
  paired = new Set(previous.paired);
  settled = previous.settled;
  expressionAnswer = previous.expressionAnswer;
  angle = previous.angle;
  message = '';
  invalid = false;
  select(previous.start, previous.end);
  save();
  render();
}

function resetFeedback() {
  message = '';
  invalid = false;
  byId('announcement').textContent = '';
}

function replace(text, start, end = start, { caret = start + text.length, pair } = {}) {
  if (input.value.length - (end - start) + text.length > maxExpressionLength) {
    message = '算式过长，请分段计算';
    return false;
  }
  const delta = text.length - (end - start);
  paired = new Set([...paired].flatMap(index => {
    if (index < start) return [index];
    if (index >= end) return [index + delta];
    return [];
  }));
  if (pair !== undefined) paired.add(pair);
  input.setRangeText(text, start, end);
  select(caret);
  return true;
}

function startEditing(continueResult) {
  if (!settled) return;
  input.value = continueResult ? previousResultExpression(settled.value) : '';
  expressionAnswer = lastAnswer;
  paired.clear();
  settled = null;
  input.setSelectionRange(input.value.length, input.value.length);
}

function edit(apply, continueResult = false) {
  const before = snapshot();
  resetFeedback();
  startEditing(continueResult);
  apply();
  if (input.value !== before.value || settled !== before.settled) remember(before);
  render();
}

function pairedGroup(name, start, end, { appendComma = false } = {}) {
  const selection = input.value.slice(start, end);
  const opening = name + '(';
  const prefix = /[a-z\d]$/i.test(input.value.slice(0, start)) && /^[a-z]/i.test(name) ? ' ' : '';
  const suffix = appendComma ? ', ' : '';
  const body = prefix + opening + selection + suffix;
  // Existing pairs inside a selection move with the selected expression.
  const preserved = [...paired].filter(index => index >= start && index < end);
  const skipPair = !!selection && !appendComma;
  if (replace(body + ')', start, end, {
    caret: start + body.length + Number(skipPair),
    pair: skipPair ? undefined : start + body.length,
  })) {
    preserved.forEach(index => paired.add(index + prefix.length + opening.length));
  }
}

function insertToken(token) {
  let start = input.selectionStart;
  const end = input.selectionEnd;
  const left = input.value.slice(0, start);
  if (token === '(') {
    pairedGroup('', start, end);
    return;
  }
  if (token === ')' && start === end && paired.has(start)) {
    paired.delete(start);
    select(start + 1);
    return;
  }
  if ((token === ')' || token === ',') && start === end) {
    const open = [...left].reduce((depth, char) => depth + (char === '(' ? 1 : char === ')' ? -1 : 0), 0);
    if (open <= 0) {
      message = token === ')' ? '这里没有可闭合的左括号' : '逗号用于分隔函数参数';
      return;
    }
  }
  if (token === '.' && start === end) {
    const literal = left.match(/(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+−-]?\d*)?$/)?.[0];
    if (literal && /[.eE]/.test(literal)) return;
    if (!literal) token = '0.';
  }

  if (binaryTokens.has(token) && start === end) {
    const tail = left.match(/(?:\s+mod\s*|[+−×÷^])[+−]?\s*$/i);
    const exponentSign = /\d[eE][+−]?$/i.test(left);
    if (exponentSign && (token === '−' || token === '+')) {
      if (/[+−]$/.test(left)) start--;
    } else if (exponentSign) {
      message = '请先输入科学计数法的指数';
      return;
    } else if ((!left.trim() || /[(,]\s*$/.test(left)) && !['−', '+'].includes(token)) {
      return;
    } else if (tail) {
      const beforeOperator = left.slice(0, tail.index).trimEnd();
      const prefixOnly = !beforeOperator || /[(,]$/.test(beforeOperator);
      const pendingUnary = /^[+−×÷^][+−]$|^mod\s*[+−]$/i.test(tail[0].trim());
      if (prefixOnly && !['−', '+'].includes(token)) return;
      if (prefixOnly || token !== '−' || pendingUnary) start = tail.index;
    }
  }

  // Keep adjacent alphabetic constants and operators lexically distinct.
  if (/^[a-z]/i.test(token) && (/[a-z]$/i.test(left) || (token === 'e' && /[\d.]$/.test(left)))) token = ' ' + token;
  if (/[a-z]$/i.test(token) && /^[a-z]/i.test(input.value.slice(end))) token += ' ';
  if (/^\d$/.test(token) && start === end && /(?:^|[+−×÷^(,\s])0$/.test(left) && !/^\d/.test(input.value.slice(end))) start--;
  replace(token, start, end);
}

const binaryTokens = new Set(['+', '−', '×', '÷', '^', ' mod ']);

function targetOperand() {
  const start = input.selectionStart;
  const end = input.selectionEnd;
  return start !== end ? { start, end, selected: true } : operandAtEnd(input.value.slice(0, start));
}

function applyUnary(name) {
  const target = targetOperand();
  if (target) pairedGroup(name, target.start, target.end);
  else pairedGroup(name, input.selectionStart, input.selectionEnd);
}

function insertMultiArgument(name) {
  const target = targetOperand();
  const start = target?.start ?? input.selectionStart;
  const end = target?.end ?? input.selectionEnd;
  pairedGroup(name, start, end, { appendComma: !!target });
  if (!target) {
    message = controls.querySelector(`[data-value="${name}"]`)?.title || '';
  }
}

function applyPostfix(symbol) {
  const target = targetOperand();
  if (!target) {
    message = '请先输入要计算的数值';
    return;
  }
  const source = input.value.slice(target.start, target.end);
  const needsGroup = target.selected || /^[+−-]/.test(source);
  const prefix = needsGroup ? '(' : '';
  const suffix = needsGroup ? ')' : '';
  replace(prefix + source + suffix + symbol, target.start, target.end);
}

function changeSign() {
  const target = targetOperand();
  if (!target) {
    const caret = input.selectionStart;
    if (input.value[caret - 1] === '−') replace('', caret - 1, caret);
    else insertToken('−');
    return;
  }
  const source = input.value.slice(target.start, target.end);
  if (!target.selected && /^[−-]/.test(source)) {
    replace(source.slice(1).replace(/^\((.+)\)$/, '$1'), target.start, target.end);
  } else if (!target.selected && /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+−-]?\d+)?$|^(?:Ans|π|e)$/i.test(source)) {
    replace('−' + source.replace(/^\+/, ''), target.start, target.end);
  } else {
    replace(`−(${source})`, target.start, target.end);
  }
}

function insertExponent() {
  const caret = input.selectionStart;
  const literal = input.value.slice(0, caret).match(/(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+−-]?\d*)?$/)?.[0];
  if (!literal || /[eE]/.test(literal)) {
    message = '先输入尾数，再按 EXP 输入 10 的指数';
    return;
  }
  // The uppercase E distinguishes an exponent marker from Euler’s constant.
  replace('E', caret, input.selectionEnd);
}

function backspace() {
  const start = input.selectionStart;
  const end = input.selectionEnd;
  if (start !== end) replace('', start, end);
  else if (start && paired.has(start) && input.value[start - 1] === '(') {
    const name = input.value.slice(0, start - 1).match(/[a-z][a-z\d]*$|[√∛]$/i);
    replace('', name ? start - 1 - name[0].length : start - 1, start + 1);
  } else if (start) {
    const mod = input.value.slice(0, start).match(/\s+mod\s*$/i);
    replace('', start - (mod?.[0].length ?? 1), start);
  }
}

function clearEntry() {
  const target = targetOperand();
  if (target) {
    replace('', target.start, target.end);
    return;
  }
  const caret = input.selectionStart;
  const unfinished = input.value.slice(0, caret).match(/[\p{L}\p{N}._]+$/u);
  if (unfinished && unfinished[0].toLowerCase() !== 'mod') replace('', unfinished.index, caret);
}

function clear() {
  edit(() => {
    replace('', 0, input.value.length);
    expressionAnswer = lastAnswer;
  });
}

function move(direction) {
  resumeFormula();
  const start = input.selectionStart;
  const end = input.selectionEnd;
  if (start === end) select(Math.max(0, Math.min(input.value.length, start + direction)));
  else select(direction < 0 ? start : end);
}

function recordedNumber(value) {
  const formatted = formatNumber(value);
  return Number(formatted) === value ? formatted : String(value);
}

function commit() {
  if (!input.value.trim()) return;
  const before = snapshot();
  resetFeedback();
  try {
    let answer = expressionAnswer;
    let calculation;
    if (settled) {
      if (!settled.repeat) return;
      const { operator, right, relative } = settled.repeat;
      const left = previousResultExpression(settled.value);
      const operand = recordedNumber(relative ? right * 100 : right);
      answer = settled.value;
      calculation = {
        expression: `${left}${operator === 'mod' ? ' mod ' : operator}${operand}${relative ? '%' : ''}`,
        value: applyOperation(operator, answer, right, relative),
        repeat: settled.repeat,
      };
    } else {
      calculation = calculateExpression(input.value, { angle, ans: answer });
    }
    remember(before);
    settled = calculation;
    input.value = displayExpression(calculation.expression);
    paired.clear();
    lastAnswer = calculation.value;
    expressionAnswer = answer;
    history.unshift({ expression: calculation.expression, value: calculation.value, angle, answer });
    history = history.slice(0, historyLimit);
    byId('announcement').textContent = `等于 ${formatNumber(calculation.value, scientific)}`;
    save();
    renderHistory();
    select(input.value.length);
  } catch (error) {
    invalid = true;
    message = error.message;
    select(input.selectionStart, input.selectionEnd);
  }
  render();
}

function changeAngle(unit) {
  if (angle !== unit) resumeFormula();
  angle = unit;
  save();
  render();
}

function memoryAction(action) {
  resetFeedback();
  if (action === 'memory-recall') {
    if (memory !== null) edit(() => {
      const start = input.selectionStart;
      const end = input.selectionEnd;
      const left = input.value.slice(0, start);
      const right = input.value.slice(end);
      const value = displayExpression(recordedNumber(memory));
      const literal = memory < 0 || /[\d.]$/.test(left) || /^[\d.]/.test(right) ? `(${value})` : value;
      replace(literal, start, end);
    });
    return;
  }
  if (action === 'memory-clear') {
    memory = null;
  } else if (current) {
    try {
      memory = action === 'memory-store' ? current.value : applyOperation(
        action === 'memory-add' ? '+' : '-', memory ?? 0, current.value,
      );
    } catch (error) {
      message = error.message;
    }
  } else {
    message = '先输入一个可计算的数值';
  }
  save();
  render();
}

controls.addEventListener('mousedown', event => {
  if (event.target.closest('button')) event.preventDefault();
});

controls.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const { action, value, insert, angle: unit } = button.dataset;
  if (unit) changeAngle(unit);
  else if (insert !== undefined || action === 'insert') {
    const token = insert ?? value;
    edit(() => token === '%' ? applyPostfix('%') : insertToken(token), binaryTokens.has(token) || token === '%');
  } else if (action.startsWith('memory-')) memoryAction(action);
  else if (action === 'shift') {
    second = !second;
    renderLayer();
  } else if (action === 'scientific') {
    scientific = !scientific;
    save();
    renderHistory();
    render();
  } else if (action === 'equals') commit();
  else if (action === 'clear') clear();
  else if (action === 'clear-entry') edit(clearEntry);
  else if (action === 'backspace') edit(backspace);
  else if (action === 'move') move(Number(value));
  else if (action === 'exponent') edit(insertExponent);
  else if (action === 'sign') edit(changeSign, true);
  else if (action === 'unary') edit(() => applyUnary(value), true);
  else if (action === 'postfix') edit(() => applyPostfix(value), true);
  else if (action === 'call') edit(() => insertMultiArgument(value), true);
});

const keyTokens = { '*': '×', '/': '÷', '-': '−' };
document.addEventListener('keydown', event => {
  if (event.isComposing || event.altKey) return;
  const editingInput = event.target === input;
  const shortcut = event.metaKey || event.ctrlKey;
  const fromPage = event.target === document.body || event.target === document.documentElement;
  const { key } = event;
  if (shortcut) {
    if (!(editingInput || fromPage)) return;
    const lower = key.toLowerCase();
    if (lower === 'z' || lower === 'y') {
      event.preventDefault();
      stepEdit(lower === 'z' && !event.shiftKey);
    } else if (lower === 'c' && input.selectionStart === input.selectionEnd && !window.getSelection()?.toString() && current) {
      event.preventDefault();
      copyResult();
    }
    return;
  }
  if (key === 'Escape' && (workspace.contains(event.target) || fromPage)) {
    event.preventDefault();
    if (historyPanel.contains(event.target)) closeHistory();
    else clear();
    return;
  }
  if (!(editingInput || fromPage)) return;

  let command;
  if (key === 'Enter' || key === '=') command = commit;
  else if (key === 'Backspace') command = () => edit(backspace);
  else if (key === 'Delete' && input.selectionStart === input.value.length) command = () => edit(clearEntry);
  else if (key === 'F9') command = () => edit(changeSign, true);
  else if (/^[\d.+*\/^%(),!²³−×÷-]$/.test(key)) {
    const token = keyTokens[key] ?? key;
    const isPostfix = /[%!²³]/.test(token);
    command = () => edit(
      () => isPostfix ? applyPostfix(token) : insertToken(token),
      isPostfix || binaryTokens.has(token),
    );
  } else if (fromPage && /^[a-zπ√∛]$/i.test(key)) {
    command = () => edit(() => replace(key, input.selectionStart, input.selectionEnd));
  }
  if (command) {
    event.preventDefault();
    command();
  }
});

function resumeFormula() {
  if (!settled) return;
  settled = null;
  resetFeedback();
  render();
}

input.addEventListener('pointerdown', resumeFormula);

input.addEventListener('keydown', event => {
  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) resumeFormula();
});

input.addEventListener('beforeinput', event => {
  nativeEdit = snapshot();
  if (event.inputType !== 'insertText' || !event.data || event.isComposing || !event.cancelable) return;
  if (event.data === '(' || event.data === ')') {
    nativeEdit = null;
    event.preventDefault();
    edit(() => insertToken(event.data));
  } else if (settled) {
    nativeEdit = null;
    event.preventDefault();
    edit(() => replace(event.data, 0, 0));
  }
});

input.addEventListener('input', () => {
  resetFeedback();
  const before = nativeEdit;
  nativeEdit = null;
  if (input.value.length > maxExpressionLength) {
    input.value = before?.value ?? input.value.slice(0, maxExpressionLength);
    if (before) select(before.start, before.end);
    message = '算式过长，请分段计算';
    render();
    return;
  }
  settled = null;
  if (before) {
    const delta = input.value.length - before.value.length;
    // Keep auto-pairs when native typing changes text before or after them.
    let start = 0;
    const prefixEnd = Math.min(before.start, input.selectionStart);
    while (start < prefixEnd && before.value[start] === input.value[start]) start++;
    let end = before.value.length;
    while (end > Math.max(start, before.end) && end + delta > input.selectionStart &&
           before.value[end - 1] === input.value[end + delta - 1]) end--;
    paired = new Set(before.paired.flatMap(index => (
      index < start ? [index] : index >= end ? [index + delta] : []
    )));
    remember(before);
  } else {
    paired.clear();
  }
  render();
});

document.addEventListener('paste', event => {
  if (event.target !== input && event.target !== document.body) return;
  const text = event.clipboardData?.getData('text')?.trim();
  if (!text) return;
  event.preventDefault();
  edit(() => replace(
    displayExpression(normalizeExpression(text.replace(/[\r\n]+/g, ' '))),
    input.selectionStart, input.selectionEnd,
  ));
});

async function copyResult() {
  if (!current) return;
  const number = formatNumber(current.value, scientific);
  try {
    await navigator.clipboard.writeText(number);
    message = '已复制结果';
  } catch {
    message = '浏览器未允许复制，可选中结果后手动复制';
  }
  render();
}

byId('copy').addEventListener('click', copyResult);
const speechSupported = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window;
byId('speak').hidden = !speechSupported;
byId('speak').addEventListener('click', () => {
  if (!input.value.trim()) return;
  const operators = { '+': '加', '−': '减', '×': '乘', '÷': '除', '^': '的次方', '(': '左括号', ')': '右括号', π: '圆周率' };
  const expression = input.value.replace(/[+−×÷^()π]/g, char => ' ' + operators[char] + ' ');
  const spoken = new SpeechSynthesisUtterance(
    expression + (current ? ` 等于 ${formatNumber(current.value, scientific)}` : ''),
  );
  spoken.lang = 'zh-CN';
  speechSynthesis.cancel();
  speechSynthesis.speak(spoken);
});

function updateKeyboard() {
  input.inputMode = touch && !virtualKeyboard ? 'none' : 'text';
  keyboardButton.hidden = !touch;
  workspace.classList.toggle('touch-input', touch);
  keyboardButton.setAttribute('aria-pressed', String(virtualKeyboard));
}
keyboardButton.addEventListener('click', () => {
  virtualKeyboard = !virtualKeyboard;
  updateKeyboard();
  if (virtualKeyboard) select(input.selectionStart, input.selectionEnd);
  else input.blur();
});

historyToggle.addEventListener('click', () => {
  historyChoice = historyPanel.hidden;
  setHistoryVisibility(historyChoice);
  if (historyChoice && compact.matches) {
    historyPanel.scrollIntoView({ block: 'nearest' });
    byId('history-title').focus({ preventScroll: true });
  }
});
function closeHistory() {
  historyChoice = false;
  setHistoryVisibility(false);
  historyToggle.focus();
}
byId('history-close').addEventListener('click', closeHistory);
compact.addEventListener('change', () => setHistoryVisibility(historyChoice ?? !compact.matches));

historyList.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const entry = history[Number(button.dataset.index)];
  remember();
  settled = null;
  paired.clear();
  resetFeedback();
  angle = entry.angle;
  expressionAnswer = Number.isFinite(entry.answer) ? entry.answer : null;
  input.value = displayExpression(entry.expression);
  if (compact.matches) {
    historyChoice = false;
    setHistoryVisibility(false);
    workspace.scrollIntoView({ block: 'start' });
  }
  select(input.value.length);
  save();
  render();
});

byId('clear-history').addEventListener('click', () => {
  if (history.length === 0 || !window.confirm('清空所有计算历史？')) return;
  history = [];
  save();
  renderHistory();
  historyToggle.focus();
});

updateKeyboard();
setHistoryVisibility(!compact.matches);
renderLayer();
renderHistory();
render();
