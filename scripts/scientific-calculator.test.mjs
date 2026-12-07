import assert from 'node:assert/strict';
import test from 'node:test';
import { applyOperation, calculateExpression as calculate, formatNumber, operandAtEnd } from '../legacy-tools/科学计算器/calculator-core.js';

test('uses scientific precedence, unary signs, and implicit multiplication', () => {
  assert.equal(calculate('2 + 3 × 4').value, 14);
  assert.equal(calculate('2^3^2').value, 512);
  assert.equal(calculate('−2^2').value, -4);
  assert.equal(calculate('2^−3').value, .125);
  assert.equal(calculate('4−−2').value, 6);
  assert.equal(calculate('3^2!').value, 9);
  assert.equal(calculate('2(3+4) + (2)3').value, 20);
  assert.equal(calculate('2π').value, 2 * Math.PI);
  assert.equal(calculate('2 e + 1').value, 2 * Math.E + 1);
  assert.throws(() => calculate('1 2'), /缺少运算符/);
});

test('completes only missing right parentheses in otherwise valid expressions', () => {
  const { expression, value, autoClosed } = calculate('sin(30 + (10−10');
  assert.equal(expression, 'sin(30 + (10-10))');
  assert.equal(formatNumber(value), '0.5');
  assert.equal(autoClosed, 2);
  assert.throws(() => calculate('sin(30 +'), /缺少一个数值/);
  assert.throws(() => calculate('2+3)'), /没有对应的左括号/);
  assert.throws(() => calculate('root(8'), /需要 2 个参数/);
});

test('evaluates angle units and handles exact quadrants', () => {
  assert.equal(calculate('cos(180)').value, -1);
  assert.equal(calculate('sin(π)', { angle: 'RAD' }).value, 0);
  assert.equal(calculate('sin(100)', { angle: 'GRAD' }).value, 1);
  assert.equal(formatNumber(calculate('asin(0.5)').value), '30');
  assert.throws(() => calculate('tan(90)'), /无定义/);
  assert.throws(() => calculate('acos(2)'), /−1 到 1/);
});

test('handles scientific notation, answer recall and display rounding', () => {
  assert.equal(calculate('２．５Ｅ－３').value, .0025);
  assert.equal(calculate('2E−3').value, .002);
  assert.equal(calculate('Ans × 3', { ans: 1 / 3 }).value, 1);
  assert.equal(calculate('Ans', { ans: 0 }).value, 0);
  assert.equal(formatNumber(calculate('0.1+0.2').value), '0.3');
  assert.equal(formatNumber(calculate('1/1000000000000').value), '1e-12');
  assert.equal(formatNumber(Number.MAX_VALUE), String(Number.MAX_VALUE));
  assert.throws(() => calculate('2E−'), /数字还没输完/);
  assert.throws(() => calculate('1.2.3'), /一个小数点/);
});

test('keeps percent and remainder distinct and repeats the last binary operation', () => {
  const { value, repeat } = calculate('200 + 10%');
  assert.equal(value, 220);
  assert.equal(applyOperation(repeat.operator, value, repeat.right, repeat.relative), 242);
  assert.equal(calculate('200 × 10%').value, 20);
  assert.equal(calculate('17 mod 5').value, 2);
  assert.equal(calculate('2 + 3 × 4').repeat.right, 12);
});

test('evaluates scientific functions and rejects invalid domains', () => {
  assert.equal(calculate('0! + 5! + 3² + 2³').value, 138);
  assert.equal(calculate('root(-8, 3) + ∛(-27)').value, -5);
  assert.equal(calculate('pow10(2) + pow2(3) + nCr(5, 2) + nPr(5, 2)').value, 138);
  assert.throws(() => calculate('1/(3-3)'), /除数不能为 0/);
  assert.throws(() => calculate('√(-1)'), /被开方数不能为负/);
  assert.throws(() => calculate('log(0)'), /真数必须大于 0/);
  assert.throws(() => calculate('(-2)!'), /非负整数/);
  assert.throws(() => calculate('171!'), /最多支持 170/);
  assert.throws(() => calculate('10^999'), /超出可计算范围/);
});

test('locates editable operands at their original offsets, including displayed root symbols', () => {
  assert.deepEqual(operandAtEnd('√(9) + −2'), { start: 7, end: 9 });
  assert.deepEqual(operandAtEnd('2×√(1 + 3)²'), { start: 2, end: 11 });
  assert.deepEqual(operandAtEnd('1 + (−3)'), { start: 4, end: 8 });
  assert.equal(operandAtEnd('2 + '), null);
});
