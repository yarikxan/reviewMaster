import { buildDiff, pairReferences, snippetLines } from './diff.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderCell(line, side) {
  const cell = el('div', `diff-cell ${line?.type ?? 'placeholder'} ${side}`);
  if (!line) { cell.setAttribute('aria-label', 'Нет соответствующей строки'); return cell; }
  const number = el('span', 'line-number', String(line.number));
  const marker = el('span', 'diff-marker', line.type === 'deleted' ? '−' : line.type === 'added' ? '+' : '');
  number.setAttribute('aria-hidden', 'true'); marker.setAttribute('aria-hidden', 'true');
  const pre = el('pre', 'diff-code'); const code = el('code');
  code.setAttribute('aria-label', `Строка ${line.number}${line.type === 'deleted' ? ', удалена' : line.type === 'added' ? ', добавлена' : ''}`);
  if (line.parts) {
    for (const part of line.parts) code.append(part.changed ? el('mark', 'diff-highlight', part.text) : document.createTextNode(part.text));
  } else code.textContent = line.text;
  pre.append(code); cell.append(number, marker, pre);
  return cell;
}

function paneHeader(reference, side, git, onNotice) {
  const header = el('div', `diff-pane-header ${side}`);
  const info = el('div', 'diff-pane-info');
  const label = el('strong', '', side === 'context' ? 'Существующий код' : side === 'before' ? 'Старая версия' : 'Новая версия');
  const meta = [];
  const commit = side === 'context' ? undefined : side === 'before' ? git?.baseCommit : git?.headCommit;
  if (commit) meta.push(commit.slice(0, 12));
  if (reference?.symbol) meta.push(reference.symbol);
  if (reference?.snippet !== undefined) meta.push(`строки ${reference.startLine}–${reference.endLine}`);
  else meta.push(reference ? 'Фрагмент не предоставлен' : 'Версия не предоставлена');
  info.append(label, el('span', 'diff-pane-meta', meta.join(' · '))); header.append(info);
  if (reference?.snippet !== undefined && navigator.clipboard?.writeText) {
    const copy = el('button', 'diff-copy', 'Копировать'); copy.type = 'button';
    copy.setAttribute('aria-label', side === 'context' ? 'Копировать контекст' : side === 'before' ? 'Копировать старую версию' : 'Копировать новую версию');
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(reference.snippet); onNotice('Фрагмент скопирован.'); }
      catch { onNotice('Не удалось скопировать. Выделите текст и скопируйте вручную.', true); }
    });
    header.append(copy);
  }
  return header;
}

export function renderContextReferences(references, { onNotice }) {
  return references.map(reference => {
    const file = el('details', 'reference context-file'); file.open = true;
    const summary = el('summary', 'reference-header');
    summary.append(el('code', 'diff-filename', reference.file)); file.append(summary);
    file.append(paneHeader(reference, 'context', undefined, onNotice));
    if (reference.snippet === undefined) {
      file.append(el('p', 'diff-note', 'Фрагмент не предоставлен в отчёте.')); return file;
    }
    const scroll = el('div', 'diff-scroll'); scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', `Контекст ${reference.file}`);
    const code = el('div', 'context-code');
    snippetLines(reference).forEach((text, i) => code.append(renderCell({ text, number: reference.startLine + i, type: 'context' }, 'context')));
    scroll.append(code); file.append(scroll); return file;
  });
}

export function renderReferences(references, { git, onNotice }) {
  return pairReferences(references).map(pair => {
    const diff = buildDiff(pair.before, pair.after);
    const file = el('details', 'reference diff-file'); file.open = true;
    const summary = el('summary', 'reference-header');
    summary.append(el('code', 'diff-filename', pair.file));
    const stats = el('span', 'diff-stats');
    if (diff.compared) {
      stats.append(el('span', 'diff-added', `+${diff.added}`), el('span', 'diff-deleted', `−${diff.deleted}`));
      stats.setAttribute('aria-label', `Добавлено строк: ${diff.added}, удалено строк: ${diff.deleted}`);
      if (!diff.added && !diff.deleted) stats.append(el('span', 'muted', 'Без изменений'));
    } else stats.append(el('span', 'muted', 'Без сравнения'));
    summary.append(stats); file.append(summary);
    if (!diff.compared) {
      const missing = [];
      if (pair.before?.snippet === undefined) missing.push('Старая версия');
      if (pair.after?.snippet === undefined) missing.push('Новая версия');
      file.append(el('p', 'diff-note', `${missing.join(' и ')}: фрагмент не предоставлен в отчёте. Для подсветки изменений нужны обе версии кода.`));
    }
    const scroll = el('div', 'diff-scroll'); scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', `Сравнение версий ${pair.file}`);
    const grid = el('div', 'diff-grid');
    const headings = el('div', 'diff-row diff-headings');
    headings.append(paneHeader(pair.before, 'before', git, onNotice), paneHeader(pair.after, 'after', git, onNotice));
    grid.append(headings);
    for (const row of diff.rows) {
      const node = el('div', 'diff-row');
      node.append(renderCell(row.before, 'before'), renderCell(row.after, 'after')); grid.append(node);
    }
    if (!diff.rows.length) {
      const empty = el('div', 'diff-row');
      for (const side of ['before', 'after']) empty.append(el('div', `diff-empty ${side}`, 'Фрагмент не предоставлен'));
      grid.append(empty);
    }
    scroll.append(grid); file.append(scroll); return file;
  });
}
