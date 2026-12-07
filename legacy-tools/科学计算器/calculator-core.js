const glyphs = {
  '×': '*', '÷': '/', '−': '-', '（': '(', '）': ')', '，': ',', '％': '%',
  '！': '!', '．': '.', '。': '.', '＋': '+', '－': '-', '＊': '*', '／': '/',
  '＾': '^', 'Π': 'π',
};

export const maxExpressionLength = 512;

export function normalizeExpression(text) {
  return text.replace(/[０-９Ａ-Ｚａ-ｚ]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/[×÷−（），％！．。＋－＊／＾Π]/g, char => glyphs[char]);
}

export function displayExpression(text) {
  return text.replace(/sqrt(?=\()/gi, '√').replace(/cbrt(?=\()/gi, '∛')
    .replace(/\bpi\b/gi, 'π').replace(/\*/g, '×').replace(/\//g, '÷').replace(/-/g, '−');
}

class CalculationError extends Error {
  constructor(message, incomplete = false) {
    super(message);
    this.incomplete = incomplete;
  }
}

function tokenize(expression) {
  const tokens = [];
  for (let start = 0; start < expression.length;) {
    const rest = expression.slice(start);
    const char = rest[0];
    let text = rest.match(/^\s+/)?.[0];
    if (text) {
      start += text.length;
      continue;
    }

    let type;
    text = rest.match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/)?.[0];
    if (text) {
      type = 'number';
      const after = rest.slice(text.length);
      if (after.startsWith('.')) throw new CalculationError('一个数字只能有一个小数点');
      if (!/[eE]/.test(text) && /^(?:E|e[+-])(?=[+-]?\s*$|[),])/.test(after)) {
        text += after.match(/^[eE][+-]?/)[0];
        type = 'incomplete-number';
      }
    } else {
      text = rest.match(/^(?:pow10|pow2)(?=\s*\()|^[a-z]+|^[π√∛]/i)?.[0];
      if (text) {
        type = text.toLowerCase() === 'mod' ? 'operator' : 'name';
      } else if ('+-*/^(),!%²³'.includes(char)) {
        text = char;
        type = 'operator';
      } else if (char === '.' && /^\.\s*$/.test(rest)) {
        text = char;
        type = 'incomplete-number';
      } else {
        throw new CalculationError(`无法识别「${char}」`);
      }
    }

    const value = text === '√' ? 'sqrt' : text === '∛' ? 'cbrt' : text.toLowerCase();
    tokens.push({ type, value, start, end: start + text.length });
    start += text.length;
  }
  return tokens;
}

const constants = new Set(['π', 'pi', 'e', 'ans']);
const arities = new Map([
  ...['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sqrt', 'cbrt', 'recip', 'abs',
    'ln', 'log', 'exp', 'pow10', 'pow2', 'floor', 'ceil'].map(name => [name, 1]),
  ['root', 2], ['ncr', 2], ['npr', 2],
]);
const binding = new Map([
  ['+', 10], ['-', 10], ['*', 20], ['/', 20], ['mod', 20], ['^', 40],
]);
const postfix = new Set(['!', '%', '²', '³']);

function parse(tokens) {
  let index = 0;
  let autoClosed = 0;
  const next = () => tokens[index]?.value;

  function closeGroup() {
    if (next() === ')') index++;
    else if (index === tokens.length) autoClosed++;
    else throw new CalculationError('这里需要右括号');
  }

  function readOperand() {
    const token = tokens[index++];
    if (!token) throw new CalculationError('还缺少一个数值', true);
    const { type, value } = token;
    if (type === 'number') return { kind: 'number', value: Number(value) };
    if (type === 'incomplete-number') throw new CalculationError('数字还没输完', true);
    if (value === '+' || value === '-') return { kind: 'sign', value, child: readExpression(30) };
    if (value === '(') {
      const child = readExpression();
      closeGroup();
      return { kind: 'group', child };
    }
    if (constants.has(value)) return { kind: 'constant', value };
    if (arities.has(value)) {
      if (next() !== '(') throw new CalculationError(`${value} 后需要左括号`, index === tokens.length);
      index++;
      const args = [readExpression()];
      while (next() === ',') {
        index++;
        args.push(readExpression());
      }
      if (args.length !== arities.get(value)) {
        throw new CalculationError(`${value} 需要 ${arities.get(value)} 个参数`, index === tokens.length);
      }
      closeGroup();
      return { kind: 'call', value, args };
    }
    if (type === 'name') throw new CalculationError(`未知名称「${value}」`);
    if (value === ')') throw new CalculationError('右括号前缺少数值');
    throw new CalculationError('这里需要一个数值');
  }

  function readExpression(minBinding = 0) {
    let left = readOperand();
    while (index < tokens.length) {
      const token = tokens[index];
      if (postfix.has(token.value)) {
        index++;
        left = { kind: 'postfix', value: token.value, child: left };
        continue;
      }
      const implicit = token.value === '(' || token.type === 'name' || (
        (token.type === 'number' || token.type === 'incomplete-number') &&
        (left.kind === 'group' || left.kind === 'call' || left.kind === 'constant' || left.kind === 'postfix')
      );
      const value = implicit ? '*' : token.value;
      const precedence = binding.get(value);
      if (precedence === undefined || precedence < minBinding) break;
      if (!implicit) index++;
      const right = readExpression(precedence + (value === '^' ? 0 : 1));
      left = { kind: 'binary', value, left, right };
    }
    return left;
  }

  const tree = readExpression();
  if (index < tokens.length) {
    if (next() === ')') throw new CalculationError('右括号没有对应的左括号');
    if (next() === ',') throw new CalculationError('逗号用于分隔函数参数');
    throw new CalculationError('两个数值之间缺少运算符');
  }
  return { tree, autoClosed };
}

function finite(number) {
  if (Number.isNaN(number)) throw new CalculationError('此运算在实数范围内无解');
  if (!Number.isFinite(number)) throw new CalculationError('结果超出可计算范围');
  return Object.is(number, -0) ? 0 : number;
}

function divide(left, right) {
  if (right === 0) throw new CalculationError('除数不能为 0');
  return left / right;
}

export function applyOperation(operator, left, right, relative = false) {
  if (relative && (operator === '+' || operator === '-')) right *= left;
  switch (operator) {
    case '+': return finite(left + right);
    case '-': return finite(left - right);
    case '*': return finite(left * right);
    case '/': return finite(divide(left, right));
    case 'mod':
      if (right === 0) throw new CalculationError('模数不能为 0');
      return finite(left % right);
    case '^':
      if (left === 0 && right < 0) throw new CalculationError('0 不能取负次幂');
      return finite(Math.pow(left, right));
    default: throw new CalculationError('未知运算符');
  }
}

function factorial(value) {
  if (!Number.isInteger(value) || value < 0) throw new CalculationError('阶乘只接受非负整数');
  if (value > 170) throw new CalculationError('阶乘最多支持 170!');
  let product = 1;
  for (let i = 2; i <= value; i++) product *= i;
  return product;
}

function arrangements(n, r, combinations) {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(r) || r < 0 || n < r) {
    throw new CalculationError('排列组合需要整数，且 0 ≤ r ≤ n');
  }
  if (combinations) r = Math.min(r, n - r);
  let product = 1;
  for (let i = 1; i <= r; i++) product = finite(product * ((n - i + 1) / (combinations ? i : 1)));
  // For small combinations, intermediate division can leave a rounding residue.
  return Math.abs(product) < 1e14 ? Math.round(product) : product;
}

function trig(name, value, angle) {
  const units = { DEG: 90, RAD: Math.PI / 2, GRAD: 100 };
  const quarter = units[angle];
  // Reduce angles expressed in degrees or gradians before conversion.
  const argument = angle === 'RAD' ? value : (value % (quarter * 4)) * (Math.PI / 2 / quarter);
  const turns = (value % (quarter * 4)) / quarter;
  if (Number.isInteger(turns) && (angle !== 'RAD' || Math.abs(value) <= Math.PI * 2)) {
    const quadrant = (turns + 4) % 4;
    if (name === 'sin') return [0, 1, 0, -1][quadrant];
    if (name === 'cos') return [1, 0, -1, 0][quadrant];
    if (quadrant % 2) throw new CalculationError('此角度的正切无定义');
    return 0;
  }
  return Math[name](argument);
}

function callFunction(name, [x, y], angle) {
  switch (name) {
    case 'sin': case 'cos': case 'tan': return trig(name, x, angle);
    case 'asin': case 'acos': case 'atan': {
      if (name !== 'atan' && Math.abs(x) > 1) throw new CalculationError('反三角函数的输入应在 −1 到 1 之间');
      const radians = Math[name](x);
      return angle === 'RAD' ? radians : radians * ((angle === 'DEG' ? 180 : 200) / Math.PI);
    }
    case 'ln': case 'log':
      if (x <= 0) throw new CalculationError('对数的真数必须大于 0');
      return name === 'ln' ? Math.log(x) : Math.log10(x);
    case 'sqrt':
      if (x < 0) throw new CalculationError('平方根的被开方数不能为负');
      return Math.sqrt(x);
    case 'cbrt': return Math.cbrt(x);
    case 'root':
      if (y === 0) throw new CalculationError('根指数不能为 0');
      if (x < 0 && !(Number.isInteger(y) && Math.abs(y % 2) === 1)) {
        throw new CalculationError('负数仅支持奇整数次根');
      }
      if (y === 3) return Math.cbrt(x);
      return x < 0 ? -((-x) ** (1 / y)) : x ** (1 / y);
    case 'recip': return divide(1, x);
    case 'exp': return Math.exp(x);
    case 'pow10': return 10 ** x;
    case 'pow2': return 2 ** x;
    case 'ncr': return arrangements(x, y, true);
    case 'npr': return arrangements(x, y, false);
    default: return Math[name](x);
  }
}

function isPercentage(node) {
  while (node.kind === 'sign' || node.kind === 'group') node = node.child;
  return node.kind === 'postfix' && node.value === '%';
}

function evaluate(node, angle, ans) {
  switch (node.kind) {
    case 'number': return finite(node.value);
    case 'constant':
      if (node.value === 'ans') {
        if (ans === null) throw new CalculationError('先完成一次计算，再使用 Ans');
        return ans;
      }
      return node.value === 'e' ? Math.E : Math.PI;
    case 'group': return evaluate(node.child, angle, ans);
    case 'sign': return (node.value === '-' ? -1 : 1) * evaluate(node.child, angle, ans);
    case 'postfix': {
      const value = evaluate(node.child, angle, ans);
      if (node.value === '!') return factorial(value);
      if (node.value === '%') return value / 100;
      return finite(value ** (node.value === '²' ? 2 : 3));
    }
    case 'call': return finite(callFunction(node.value, node.args.map(arg => evaluate(arg, angle, ans)), angle));
    case 'binary':
      return applyOperation(node.value, evaluate(node.left, angle, ans), evaluate(node.right, angle, ans), isPercentage(node.right));
  }
}

export function calculateExpression(source, { angle = 'DEG', ans = null } = {}) {
  const expression = normalizeExpression(source.trim());
  if (expression.length > maxExpressionLength) throw new CalculationError('算式过长，请分段计算');
  const { tree, autoClosed } = parse(tokenize(expression));
  let root = tree;
  while (root.kind === 'group') root = root.child;
  let value;
  let repeat = null;
  if (root.kind === 'binary') {
    repeat = { operator: root.value, right: evaluate(root.right, angle, ans), relative: isPercentage(root.right) };
    value = applyOperation(repeat.operator, evaluate(root.left, angle, ans), repeat.right, repeat.relative);
  } else {
    value = evaluate(tree, angle, ans);
  }
  return { value: finite(value), expression: expression + ')'.repeat(autoClosed), autoClosed, repeat };
}

export function formatNumber(value, scientific = false) {
  let rounded = Number.isSafeInteger(value) ? value : +value.toPrecision(15);
  if (!Number.isFinite(rounded)) rounded = value;
  if (scientific) return rounded.toExponential();
  if (Math.abs(rounded) >= 1e15 || (rounded !== 0 && Math.abs(rounded) < 1e-9)) return rounded.toExponential();
  return String(rounded);
}

// The operand ending at the caret can be a literal, a function call, or a group.
export function operandAtEnd(text) {
  let tokens;
  try {
    tokens = tokenize(normalizeExpression(text));
  } catch {
    return null;
  }
  const last = tokens.at(-1);
  if (!last) return null;
  let i = tokens.length - 1;
  while (i >= 0 && postfix.has(tokens[i].value)) i--;
  if (tokens[i]?.value === ')') {
    let depth = 1;
    while (i > 0 && depth > 0) {
      i--;
      if (tokens[i].value === ')') depth++;
      if (tokens[i].value === '(') depth--;
    }
    if (depth) return null;
    if (arities.has(tokens[i - 1]?.value)) i--;
  } else if (!['number', 'incomplete-number'].includes(tokens[i]?.type) && !constants.has(tokens[i]?.value)) {
    return null;
  }
  while (i > 0 && ['+', '-'].includes(tokens[i - 1].value)) {
    const before = tokens[i - 2]?.value;
    if (before !== undefined && !binding.has(before) && before !== '(' && before !== ',') break;
    i--;
  }
  return { start: tokens[i].start, end: last.end };
}
