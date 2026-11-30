const MAX_DIFF_CELLS = 250_000;

export function snippetLines(reference) {
  if (reference?.snippet === undefined) return [];
  const text = reference.snippet.replaceAll('\r\n', '\n');
  return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n');
}

// Match fragments within a file and symbol in source order, regardless of report order.
export function pairReferences(references) {
  const files = new Map();
  references.forEach((ref, index) => {
    if (!files.has(ref.file)) files.set(ref.file, []);
    files.get(ref.file).push({ ref, index });
  });
  const pairs = [];
  for (const [file, entries] of files) {
    const ordered = side => entries.filter(entry => entry.ref.side === side)
      .sort((a, b) => (a.ref.startLine ?? Infinity) - (b.ref.startLine ?? Infinity) || a.index - b.index);
    const before = ordered('before'), after = ordered('after');
    const used = new Set();
    const add = (old, current) => {
      if (old) used.add(old);
      if (current) used.add(current);
      pairs.push({ file, before: old?.ref, after: current?.ref, index: Math.min(old?.index ?? Infinity, current?.index ?? Infinity) });
    };
    for (const old of before) {
      const current = after.find(entry => !used.has(entry) && entry.ref.symbol === old.ref.symbol);
      if (current) add(old, current);
    }
    const remainingBefore = before.filter(entry => !used.has(entry));
    const remainingAfter = after.filter(entry => !used.has(entry));
    // A single pair can also describe a renamed symbol. Multiple ambiguous fragments stay separate.
    if (remainingBefore.length === 1 && remainingAfter.length === 1) add(remainingBefore[0], remainingAfter[0]);
    for (const entry of entries) if (!used.has(entry)) add(entry.ref.side === 'before' ? entry : undefined, entry.ref.side === 'after' ? entry : undefined);
  }
  return pairs.sort((a, b) => a.index - b.index).map(({ index, ...pair }) => pair);
}

function sequenceDiff(before, after, budget) {
  const operations = [];
  let start = 0, oldEnd = before.length, newEnd = after.length;
  while (start < oldEnd && start < newEnd && before[start] === after[start]) {
    operations.push({ type: 'equal', value: before[start++] });
  }
  while (oldEnd > start && newEnd > start && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd--; }
  const oldLength = oldEnd - start, newLength = newEnd - start;
  const cells = (oldLength + 1) * (newLength + 1);
  if (!oldLength || !newLength || cells > budget.remaining) {
    // Bound both memory and work for large/unrelated snippets; shared edges remain aligned.
    for (let i = start; i < oldEnd; i++) operations.push({ type: 'delete', value: before[i] });
    for (let j = start; j < newEnd; j++) operations.push({ type: 'insert', value: after[j] });
  } else {
    budget.remaining -= cells;
    const width = newLength + 1;
    const lengths = new Uint32Array(cells);
    for (let i = oldLength - 1; i >= 0; i--) {
      for (let j = newLength - 1; j >= 0; j--) {
        lengths[i * width + j] = before[start + i] === after[start + j]
          ? 1 + lengths[(i + 1) * width + j + 1]
          : Math.max(lengths[(i + 1) * width + j], lengths[i * width + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < oldLength || j < newLength) {
      if (i < oldLength && j < newLength && before[start + i] === after[start + j]) {
        operations.push({ type: 'equal', value: before[start + i] }); i++; j++;
      } else if (i < oldLength && (j === newLength || lengths[(i + 1) * width + j] >= lengths[i * width + j + 1])) {
        operations.push({ type: 'delete', value: before[start + i++] });
      } else operations.push({ type: 'insert', value: after[start + j++] });
    }
  }
  for (let i = oldEnd; i < before.length; i++) operations.push({ type: 'equal', value: before[i] });
  return operations;
}

function inlineDiff(before, after, budget) {
  const parts = { before: [], after: [] };
  const append = (side, text, changed) => {
    const previous = parts[side].at(-1);
    if (previous?.changed === changed) previous.text += text;
    else parts[side].push({ text, changed });
  };
  // Lexical tokens avoid fragmented highlights inside identifiers and keep Unicode intact.
  const tokens = text => text.match(/[\p{L}\p{M}\p{N}_$]+|[^\p{L}\p{M}\p{N}_$\s]|\s+/gu) ?? [];
  for (const operation of sequenceDiff(tokens(before), tokens(after), budget)) {
    if (operation.type !== 'insert') append('before', operation.value, operation.type === 'delete');
    if (operation.type !== 'delete') append('after', operation.value, operation.type === 'insert');
  }
  return parts;
}

export function buildDiff(before, after) {
  const oldLines = snippetLines(before), newLines = snippetLines(after);
  const compared = before?.snippet !== undefined && after?.snippet !== undefined;
  const rows = [];
  let deleted = 0, added = 0;
  const line = (text, number, type = 'context', parts) => ({ text, number, type, parts });
  if (!compared) {
    for (let i = 0; i < Math.max(oldLines.length, newLines.length); i++) rows.push({
      before: i < oldLines.length ? line(oldLines[i], before.startLine + i) : null,
      after: i < newLines.length ? line(newLines[i], after.startLine + i) : null
    });
    return { rows, compared, deleted, added };
  }
  const operations = sequenceDiff(oldLines, newLines, { remaining: MAX_DIFF_CELLS });
  const inlineBudget = { remaining: MAX_DIFF_CELLS };
  let oldNumber = before.startLine, newNumber = after.startLine;
  for (let index = 0; index < operations.length;) {
    const operation = operations[index];
    if (operation.type === 'equal') {
      rows.push({ before: line(operation.value, oldNumber++), after: line(operation.value, newNumber++) });
      index++; continue;
    }
    const removed = [], inserted = [];
    while (index < operations.length && operations[index].type !== 'equal') {
      const entry = operations[index++];
      (entry.type === 'delete' ? removed : inserted).push(entry.value);
    }
    deleted += removed.length; added += inserted.length;
    for (let i = 0; i < Math.max(removed.length, inserted.length); i++) {
      const parts = i < removed.length && i < inserted.length ? inlineDiff(removed[i], inserted[i], inlineBudget) : undefined;
      rows.push({
        before: i < removed.length ? line(removed[i], oldNumber++, 'deleted', parts?.before) : null,
        after: i < inserted.length ? line(inserted[i], newNumber++, 'added', parts?.after) : null
      });
    }
  }
  return { rows, compared, deleted, added };
}
