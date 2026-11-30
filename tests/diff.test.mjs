import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDiff, pairReferences, snippetLines } from '../web/diff.js';

const ref = (snippet, startLine = 1, side = 'after', extra = {}) => ({ file: 'src/search.js', side, snippet, startLine, ...extra });
const texts = (diff, side) => diff.rows.flatMap(row => row[side] ? [row[side].text] : []);

test('insertions and deletions align context and preserve independent source numbers', () => {
  const diff = buildDiff(ref('start\nremoved\nkeep\nend', 10), ref('start\nkeep\ninserted\nextra\nend', 40));
  assert.deepEqual(diff.rows.map(row => [row.before?.number, row.after?.number]), [
    [10, 40], [11, undefined], [12, 41], [undefined, 42], [undefined, 43], [13, 44]
  ]);
  assert.equal(diff.deleted, 1); assert.equal(diff.added, 2);
  assert.equal(diff.rows[1].before.type, 'deleted'); assert.equal(diff.rows[3].after.type, 'added');
});

test('replacements highlight changed tokens and keep Unicode and whitespace intact', () => {
  const before = '  const icon = "😃"; // старый';
  const after = '  const icon = "🚀"; // новый';
  const diff = buildDiff(ref(before), ref(after));
  const row = diff.rows[0];
  assert.equal(diff.deleted, 1); assert.equal(diff.added, 1);
  for (const [side, original, emoji] of [['before', before, '😃'], ['after', after, '🚀']]) {
    assert.equal(row[side].parts.map(part => part.text).join(''), original);
    assert.equal(row[side].parts[0].text, '  const icon = "');
    assert.ok(row[side].parts.some(part => part.changed && part.text.includes(emoji)));
  }
});

test('changed identifiers are highlighted as whole tokens', () => {
  const row = buildDiff(ref('const value = oldName;'), ref('const value = newName;')).rows[0];
  assert.deepEqual(row.before.parts, [{ text: 'const value = ', changed: false }, { text: 'oldName', changed: true }, { text: ';', changed: false }]);
  assert.deepEqual(row.after.parts, [{ text: 'const value = ', changed: false }, { text: 'newName', changed: true }, { text: ';', changed: false }]);
});

test('identical snippets normalize CRLF and trailing terminators without false changes', () => {
  const diff = buildDiff(ref('a\r\n\r\nb\r\n', 3), ref('a\n\nb', 20));
  assert.equal(diff.added, 0); assert.equal(diff.deleted, 0);
  assert.deepEqual(texts(diff, 'before'), ['a', '', 'b']);
  assert.ok(diff.rows.every(row => row.before.type === 'context' && row.after.type === 'context'));
  assert.deepEqual(snippetLines(ref('\n')), ['']);
});

test('missing snapshots never imply that the entire available version was added or deleted', () => {
  for (const [before, after] of [[undefined, ref('a\nb')], [ref('a\nb'), undefined], [{ file: 'x' }, ref('a\nb')], [undefined, undefined]]) {
    const diff = buildDiff(before, after);
    assert.equal(diff.compared, false); assert.equal(diff.added, 0); assert.equal(diff.deleted, 0);
    assert.ok(diff.rows.every(row => (!row.before || row.before.type === 'context') && (!row.after || row.after.type === 'context')));
  }
});

test('references pair by file and symbol, sort repeated ranges, and keep ambiguous fragments separate', () => {
  const beforeFirst = ref('old first', 10, 'before', { symbol: 'search' });
  const beforeSecond = ref('old second', 80, 'before', { symbol: 'search' });
  const afterFirst = ref('new first', 12, 'after', { symbol: 'search' });
  const afterSecond = ref('new second', 90, 'after', { symbol: 'search' });
  const other = ref('other', 1, 'after', { file: 'other.js' });
  const pairs = pairReferences([afterSecond, beforeFirst, other, afterFirst, beforeSecond]);
  assert.deepEqual(pairs.map(pair => [pair.before?.snippet, pair.after?.snippet]), [
    ['old second', 'new second'], ['old first', 'new first'], [undefined, 'other']
  ]);
  const ambiguous = pairReferences([
    ref('a', 1, 'before', { symbol: 'a' }), ref('b', 2, 'before', { symbol: 'b' }),
    ref('c', 1, 'after', { symbol: 'c' }), ref('d', 2, 'after', { symbol: 'd' })
  ]);
  assert.equal(ambiguous.length, 4);
  assert.ok(ambiguous.every(pair => !pair.before || !pair.after));
});

test('a single pair supports a renamed symbol and file-only references remain visible', () => {
  const before = ref('old', 1, 'before', { symbol: 'oldName' });
  const after = ref('new', 1, 'after', { symbol: 'newName' });
  assert.deepEqual(pairReferences([after, before]), [{ file: before.file, before, after }]);
  const fileOnly = { file: 'readme.md', side: 'before' };
  assert.deepEqual(pairReferences([fileOnly]), [{ file: fileOnly.file, before: fileOnly, after: undefined }]);
});

test('large unrelated snippets and long lines use bounded diff work without dropping text', () => {
  const before = ['start', ...Array.from({ length: 1500 }, (_, i) => `old ${i}`), 'end'].join('\n');
  const after = ['start', ...Array.from({ length: 1500 }, (_, i) => `new ${i}`), 'end'].join('\n');
  const diff = buildDiff(ref(before), ref(after));
  assert.equal(diff.deleted, 1500); assert.equal(diff.added, 1500);
  assert.deepEqual(texts(diff, 'before'), before.split('\n'));
  assert.deepEqual(texts(diff, 'after'), after.split('\n'));
  const longBefore = `prefix ${'a'.repeat(14_000)} suffix`;
  const longAfter = `prefix ${'b'.repeat(14_000)} suffix`;
  const row = buildDiff(ref(longBefore), ref(longAfter)).rows[0];
  assert.deepEqual(row.before.parts, [{ text: 'prefix ', changed: false }, { text: 'a'.repeat(14_000), changed: true }, { text: ' suffix', changed: false }]);
  assert.equal(row.after.parts.map(part => part.text).join(''), longAfter);
});

test('mixed edits with repeated lines reconstruct both source snapshots exactly', () => {
  let seed = 17;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed; };
  for (let run = 0; run < 100; run++) {
    const before = Array.from({ length: 1 + random() % 25 }, () => `line ${random() % 7}`);
    const after = Array.from({ length: 1 + random() % 25 }, () => `line ${random() % 7}`);
    const diff = buildDiff(ref(before.join('\n'), 10), ref(after.join('\n'), 50));
    assert.deepEqual(texts(diff, 'before'), before); assert.deepEqual(texts(diff, 'after'), after);
    assert.deepEqual(diff.rows.flatMap(row => row.before ? [row.before.number] : []), before.map((_, i) => 10 + i));
    assert.deepEqual(diff.rows.flatMap(row => row.after ? [row.after.number] : []), after.map((_, i) => 50 + i));
    for (const row of diff.rows) for (const side of ['before', 'after']) if (row[side]?.parts) {
      assert.equal(row[side].parts.map(part => part.text).join(''), row[side].text);
    }
  }
});
