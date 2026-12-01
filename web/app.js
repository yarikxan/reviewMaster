import { renderReferences, renderContextReferences } from './diff-view.js';

const $ = id => document.getElementById(id);
const labels = {
  user_story: 'User Story', user_request: 'Запрос пользователя', agent_discovered: 'Выявлено агентом', mr_review: 'MR review', human_review: 'Замечание человека',
  implemented: 'Реализовано', partial: 'Частично', missing: 'Не реализовано',
  pending: 'Ожидает проверки', accepted: 'Принято', changes_requested: 'Нужны доработки', stale: 'Повторная проверка',
  open: 'Открыто', resolved: 'Разрешено', passed: 'Пройдена', failed: 'Не пройдена', not_run: 'Не выполнялась',
  unit_test: 'Unit test', integration_test: 'Integration test', manual: 'Ручная проверка', command: 'Команда', other: 'Другое'
};
const state = { session: new URLSearchParams(location.search).get('session') || '', selected: '', snapshot: null, sessions: [], token: '', epoch: 0, saving: false, connected: false };
const drafts = new Map();
const pendingSubmissions = new Map();
let refreshing, refreshEpoch, sessionsRendered = false;
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function badge(value, text = labels[value] ?? value) { return el('span', `badge ${value}`, text); }
function button(text, action, className = '') {
  const node = el('button', className, text); node.type = 'button'; node.addEventListener('click', action); return node;
}
function notice(text, error = false) { $('notice').textContent = text; $('notice').className = `notice${error ? ' error' : ''}`; $('notice').hidden = !text; }
function connection(ok, text) {
  state.connected = ok; $('connection').textContent = text; $('connection').className = `connection${ok ? '' : ' offline'}`;
}
function milliseconds(value) {
  const leap = /:60(?=(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$)/;
  return Date.parse(value.replace(leap, ':59')) + (leap.test(value) ? 1000 : 0);
}
function date(value) { return new Date(milliseconds(value)).toLocaleString('ru-RU'); }
function versions() { return { expectedFeedbackVersion: state.snapshot.feedback.version, expectedReportRevision: state.snapshot.report.revision }; }
function differs(ctx) { return ctx && (ctx.expectedFeedbackVersion !== state.snapshot.feedback.version || ctx.expectedReportRevision !== state.snapshot.report.revision); }
function reviewState(id) {
  const review = state.snapshot.feedback.reviews.find(r => r.requirementId === id);
  const status = review?.status ?? 'pending';
  return { review, status: status !== 'pending' && review.reviewedRevision < state.snapshot.report.revision ? 'stale' : status };
}
async function api(path, options = {}) {
  const response = await fetch(path, { ...options, cache: 'no-store', headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}) }, signal: AbortSignal.timeout(12000) });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error?.message ?? `HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return data;
}
function preserveUI(action) {
  const active = document.activeElement;
  const selection = typeof active?.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : undefined;
  const scroll = [window.scrollX, window.scrollY];
  const sidebarScroll = $('sidebar')?.scrollTop;
  action();
  if (active?.isConnected) {
    active.focus({ preventScroll: true });
    if (selection) active.setSelectionRange(...selection);
  }
  if (sidebarScroll !== undefined) $('sidebar').scrollTop = sidebarScroll;
  window.scrollTo(...scroll);
}
function renderSessions() {
  sessionsRendered = true;
  const select = $('session-select');
  const options = [new Option('Все отчёты', ''), ...state.sessions.map(s => new Option(s.title, s.sessionId))];
  if (state.session && !state.sessions.some(s => s.sessionId === state.session)) options.push(new Option(state.session, state.session));
  select.replaceChildren(...options); select.value = state.session;
  const cards = $('session-cards'); cards.replaceChildren();
  if (!state.sessions.length) {
    const empty = el('div', 'empty'); empty.append(el('h2', '', 'Пока нет опубликованных отчётов'), el('p', 'muted', 'Запустите сервер и опубликуйте examples/report.json через PUT /api/sessions/pdf-global-search/report. Готовые команды для PowerShell и bash — в README.'));
    cards.append(empty); return;
  }
  for (const session of state.sessions) {
    const card = el('a', 'session-card'); card.href = `/?session=${encodeURIComponent(session.sessionId)}`;
    card.append(el('h2', '', session.title), el('code', 'muted', session.sessionId), el('p', 'metadata', `Rev ${session.revision} · ${session.requirementCount} требований · ${date(session.publishedAt)}`));
    card.addEventListener('click', event => { if (!event.ctrlKey && !event.metaKey && !event.shiftKey) { event.preventDefault(); selectSession(session.sessionId); } });
    cards.append(card);
  }
}
function renderInfo() {
  const { report } = state.snapshot; const info = $('report-info'); info.replaceChildren();
  info.append(el('h1', '', report.title), badge('revision', `Rev ${report.revision}`));
  const meta = el('div', 'metadata'); meta.append(el('span', '', `Опубликован ${date(report.publishedAt)}`), el('span', '', report.sessionId));
  if (report.git?.branch !== undefined) meta.append(el('span', '', `Ветка: ${report.git.branch}`));
  info.append(meta);
  if (report.description !== undefined) info.append(el('p', '', report.description));
  if (report.git) {
    const details = el('details'); details.append(el('summary', '', 'Контекст репозитория'));
    for (const [key, value] of Object.entries(report.git)) details.append(el('p', 'metadata', `${key}: ${value}`));
    info.append(details);
  }
  if (report.knownLimitations?.length) {
    const details = el('details'); details.append(el('summary', '', 'Известные ограничения'));
    const list = el('ul'); report.knownLimitations.forEach(text => list.append(el('li', '', text))); details.append(list); info.append(details);
  }
}
const workflowLabels = {
  implementing: 'Выполняется реализация', verifying: 'Выполняются проверки', awaiting_review: 'Ожидание человеческого ревью',
  queued: 'Замечания отправлены, ожидают обработки', reworking: 'Агент исправляет замечания', completed: 'Реализация принята',
  blocked: 'Требуется вмешательство пользователя', failed: 'Ошибка обработки', cancelled: 'Автоматическое продолжение отменено'
};
function hasUnsavedDrafts() {
  return [...drafts.values()].some(d => d.session === state.session && (d.type === 'new' ? Boolean(d.control.value.trim()) : d.type === 'edit' ? d.control.value !== d.initial : Boolean(d.ctx)));
}
function renderWorkflow() {
  const panel = $('workflow-panel'); panel.replaceChildren();
  const { workflow: w, gate } = state.snapshot ?? {};
  if (!w || !gate) return;
  panel.append(el('h2', '', workflowLabels[w.state]), el('p', 'metadata', `Итерация ${w.iteration} · Rev ${w.reportRevision} · Изменено ${date(w.updatedAt)}`));
  if (w.submissionId) panel.append(el('p', 'metadata', `Зафиксированное ревью: ${w.submissionId}`));
  if (w.lastRun) panel.append(el('p', 'metadata', `Последний запуск: ${w.lastRun.outcome}${w.lastRun.code ? ` · ${w.lastRun.code}` : ''}`));
  if (w.problem) panel.append(el('p', 'warning', w.problem.message));
  if (['failed', 'cancelled'].includes(w.state)) panel.append(el('p', 'muted', 'Перед повтором проверьте рабочее дерево. Повтор обработает тот же snapshot; изменения исходников не откатываются.'));
  if (['queued', 'reworking', 'verifying'].includes(w.state)) panel.append(el('p', 'muted', 'Ревью уже зафиксировано. Новые и изменённые замечания сохраняются для следующего человеческого ревью и не входят в текущий snapshot.'));
  panel.append(el('p', 'muted', w.registration.autoContinue ? `Автоматическое продолжение включено · лимит ${w.registration.maxIterations} итераций. Используйте сессию и рабочее дерево только через Bridge.` : 'Автоматическое продолжение выключено. Доступны ручная публикация и локальный запуск через Review Bridge.'));
  if (w.cancelRequested) panel.append(el('p', 'warning', 'Запрошено прерывание. Ожидается подтверждение остановки; изменения исходников не откатываются.'));
  const pending = pendingSubmissions.get(state.session);
  const actions = el('div', 'actions');
  if (pending) {
    const retry = button('Проверить отправку ревью', () => submitDecision(pending.decision)); retry.disabled = state.saving;
    actions.append(retry); panel.append(el('p', 'warning', 'Ответ на отправку не получен. Повтор использует тот же submissionId и не создаёт вторую итерацию.'));
  } else if (w.state === 'awaiting_review') {
    for (const [decision, label] of [['approve', 'Принять реализацию'], ['request_changes', 'Отправить замечания агенту']]) {
      const reasons = [...gate[decision].reasons];
      if (hasUnsavedDrafts()) reasons.push('Сохраните или очистите черновики перед завершением ревью.');
      const action = button(label, () => submitDecision(decision), 'primary'); action.disabled = state.saving || reasons.length > 0;
      action.title = reasons.join(' '); actions.append(action);
      if (reasons.length) panel.append(el('p', 'muted', `${label}: ${reasons.join(' ')}`));
    }
  }
  if (w.registration.autoContinue) actions.append(button('Отключить автопродолжение', () => workflowAction('disable')));
  if (['queued', 'reworking', 'verifying'].includes(w.state)) actions.append(button('Отменить выполнение', () => workflowAction('cancel')));
  if (['failed', 'blocked', 'cancelled'].includes(w.state) && w.submissionId && w.lastRun?.code !== 'EXECUTION_UNCERTAIN' && !w.publication) actions.append(button('Повторить обработку замечаний', () => workflowAction('retry')));
  for (const b of actions.children) b.disabled ||= state.saving;
  panel.append(actions);
}
function newSubmissionId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16)); bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
async function submitDecision(decision) {
  if (state.saving) return;
  const session = state.session;
  let payload = pendingSubmissions.get(session);
  if (!payload) {
    if (hasUnsavedDrafts() || !state.snapshot.gate[decision].allowed) return;
    payload = { decision, ...versions(), submissionId: newSubmissionId() }; pendingSubmissions.set(session, payload);
  }
  state.saving = true; state.epoch++; renderWorkflow(); preserveUI(renderFeedback);
  try {
    await api(`/api/sessions/${encodeURIComponent(session)}/review-submit`, { method: 'POST', body: JSON.stringify(payload) });
    pendingSubmissions.delete(session); notice(decision === 'approve' ? 'Реализация принята.' : 'Замечания зафиксированы и отправлены на обработку.');
  } catch (error) {
    if (error.status && error.status < 500) pendingSubmissions.delete(session);
    notice(`Не удалось подтвердить завершение ревью. ${error.message}`, true);
  } finally { state.saving = false; await refresh(); if (state.snapshot) { renderWorkflow(); preserveUI(renderFeedback); } }
}
async function workflowAction(action) {
  if (state.saving) return;
  const session = state.session, version = state.snapshot.workflow.version;
  state.saving = true; state.epoch++; renderWorkflow();
  try { await api(`/api/sessions/${encodeURIComponent(session)}/workflow-actions`, { method: 'POST', body: JSON.stringify({ action, expectedWorkflowVersion: version }) }); notice('Действие сохранено.'); }
  catch (error) { notice(`Не удалось выполнить действие: ${error.message}`, true); }
  finally { state.saving = false; await refresh(); if (state.snapshot) renderWorkflow(); }
}
function removedRequirements() {
  const { report, feedback } = state.snapshot;
  const existing = new Set(report.requirements.map(r => r.id)); const removed = new Map();
  for (const item of [...feedback.reviews, ...feedback.comments]) if (!existing.has(item.requirementId)) removed.set(item.requirementId, item.requirementTitle);
  return removed;
}
function renderList() {
  const { report, feedback } = state.snapshot;
  const list = $('requirement-list'); list.replaceChildren();
  const accepted = report.requirements.filter(r => reviewState(r.id).status === 'accepted').length;
  $('progress').textContent = `${accepted} / ${report.requirements.length} принято`;
  const item = (id, title, requirement) => {
    const node = button('', () => selectRequirement(id), `requirement-item${state.selected === id ? ' active' : ''}`);
    node.setAttribute('aria-current', state.selected === id ? 'true' : 'false');
    node.append(el('span', 'requirement-id', id), el('strong', '', title));
    if (requirement) node.append(el('span', 'source-label', labels[requirement.source.kind]));
    const tags = el('span', 'labels');
    if (requirement) tags.append(badge(requirement.implementation.status));
    tags.append(badge(reviewState(id).status)); node.append(tags);
    const count = feedback.comments.filter(c => c.requirementId === id && c.status === 'open').length;
    node.append(el('span', 'comment-count', `Открытых замечаний: ${count}`)); list.append(node);
  };
  report.requirements.forEach(r => item(r.id, r.title, r));
  const removed = removedRequirements();
  if (removed.size) { list.append(el('h3', 'removed-heading', 'Требования, отсутствующие в текущей ревизии')); removed.forEach((title, id) => item(id, title)); }
}
function section(title) { const node = el('section'); node.append(el('h2', '', title)); return node; }
function renderRequirement() {
  const body = $('requirement-body'); body.replaceChildren();
  const r = state.snapshot.report.requirements.find(r => r.id === state.selected);
  if (!r) {
    body.append(el('p', 'eyebrow', state.selected), el('h1', '', removedRequirements().get(state.selected) ?? 'Требование отсутствует'), el('p', 'warning', 'Требование отсутствует в текущей ревизии. Сохранённые замечания доступны ниже. Новая оценка и новые замечания для него недоступны.')); return;
  }
  body.append(el('p', 'eyebrow', r.id), el('h1', '', r.title));
  const expected = section('Требование'); expected.append(el('p', '', r.description)); body.append(expected);
  const source = section('Источник'); source.append(badge('source', labels[r.source.kind]));
  if (r.source.reference !== undefined) source.append(el('p', 'metadata', r.source.reference));
  if (r.source.originalText !== undefined) source.append(el('blockquote', '', r.source.originalText)); body.append(source);
  if (r.context) {
    const context = section('Контекст'); context.className = 'requirement-context';
    context.append(el('p', 'muted', 'Код и решения, существовавшие до изменений.'), el('p', '', r.context.summary));
    context.append(...renderContextReferences(r.context.references, { onNotice: notice })); body.append(context);
  }
  const implementation = section('Реализация'); implementation.append(badge(r.implementation.status), el('p', '', r.implementation.summary));
  if (r.implementation.rationale !== undefined) implementation.append(el('h3', '', 'Обоснование'), el('p', '', r.implementation.rationale));
  if (r.implementation.status === 'implemented' && !r.implementation.references.length) implementation.append(el('p', 'warning', 'Нет ссылок на код'));
  implementation.append(...renderReferences(r.implementation.references, { git: state.snapshot.report.git, onNotice: notice }));
  body.append(implementation);
  const verification = section('Проверки');
  if (!r.verification?.length) verification.append(el('p', 'muted', 'Сведения о проверках не предоставлены.'));
  for (const check of r.verification ?? []) {
    const node = el('div', 'verification'); node.append(badge(check.status), el('span', 'muted', ` · ${labels[check.type]}`), el('p', '', check.description));
    if (check.evidence !== undefined) node.append(el('p', 'muted', check.evidence)); verification.append(node);
  }
  body.append(verification);
}
function draftKey(type, id) { return `${state.session}/${type}/${id}`; }
function draftForm(type, id, initial = '') {
  const key = draftKey(type, id);
  if (drafts.has(key)) return drafts.get(key);
  const draft = { key, type, id, session: state.session, ctx: null, openedRevision: state.snapshot.report.revision, blocked: false, uncertain: false, busy: false, initial };
  const form = el('form', 'draft-form'); draft.node = form;
  const label = el('label', '', type === 'new' ? 'Новое замечание' : type === 'edit' ? 'Редактирование замечания' : 'Статус проверки');
  const control = el(type === 'review' ? 'select' : 'textarea'); draft.control = control;
  control.id = `draft-${type}-${id}`; label.htmlFor = control.id;
  if (type === 'review') for (const status of ['pending', 'accepted', 'changes_requested']) control.add(new Option(labels[status], status));
  else { control.maxLength = 8000; control.required = true; control.rows = 3; }
  control.value = initial;
  control.addEventListener('input', () => { draft.ctx ??= versions(); draft.result.textContent = ''; updateDraft(draft); renderWorkflow(); });
  const actions = el('div', 'actions'); const save = el('button', 'primary', type === 'new' ? 'Добавить замечание' : 'Сохранить'); save.type = 'submit'; draft.save = save; actions.append(save);
  if (type === 'edit') actions.append(button('Отменить', () => { drafts.delete(key); renderFeedback(); }));
  const warning = el('div', 'draft-warning'); draft.warning = warning; warning.hidden = true;
  const result = el('p', 'form-result'); draft.result = result; result.setAttribute('role', 'status');
  form.append(label, control, actions, warning, result);
  form.addEventListener('submit', event => { event.preventDefault(); saveDraft(draft); });
  drafts.set(key, draft); return draft;
}
function updateDraft(draft) {
  if (draft.session !== state.session || !state.snapshot) return;
  const stale = differs(draft.ctx) || draft.openedRevision !== state.snapshot.report.revision;
  const removed = draft.type !== 'edit' && !state.snapshot.report.requirements.some(r => r.id === draft.id);
  draft.save.disabled = state.saving || draft.busy || draft.blocked || stale || draft.uncertain || removed;
  draft.control.disabled = draft.busy;
  draft.warning.hidden = !(stale || draft.blocked || draft.uncertain || removed);
  draft.warning.replaceChildren();
  if (!draft.warning.hidden) {
    if (removed) { draft.warning.append(el('span', '', 'Требование отсутствует в текущем отчёте. Отправить новый отзыв нельзя; текст черновика сохранён и доступен для копирования.')); return; }
    draft.warning.append(el('span', '', draft.uncertain ? 'Результат запроса неизвестен. Обновите данные и проверьте список замечаний: запись могла сохраниться. Черновик сохранён в этой вкладке.' : 'Отчёт или обратная связь изменились. Проверьте актуальные данные и черновик перед повторной отправкой.'));
    draft.warning.append(button('Данные проверены · использовать текущую версию', async () => {
      const ok = await refresh();
      if (!ok || draft.session !== state.session) return;
      draft.ctx = versions(); draft.openedRevision = state.snapshot.report.revision; draft.blocked = false; draft.uncertain = false;
      draft.result.textContent = 'Теперь проверьте текст и нажмите кнопку сохранения.'; updateDraft(draft);
    }));
  }
}
function renderFeedback() {
  const { feedback, report } = state.snapshot;
  const r = report.requirements.find(r => r.id === state.selected);
  const reviewBox = $('review-box'); reviewBox.replaceChildren();
  const review = reviewState(state.selected);
  if (review.status === 'stale') reviewBox.append(el('p', 'warning', `Требуется повторная проверка. Предыдущая оценка: ${labels[review.review.status]}, Rev ${review.review.reviewedRevision}.`));
  else reviewBox.append(badge(review.status));
  if (review.review) reviewBox.append(el('p', 'metadata', `Оценка Rev ${review.review.reviewedRevision} · ${date(review.review.updatedAt)}`));
  if (r) {
    const draft = draftForm('review', r.id, review.status === 'stale' ? 'pending' : review.status);
    if (!draft.ctx) draft.control.value = review.status === 'stale' ? 'pending' : review.status;
    reviewBox.append(draft.node); updateDraft(draft);
  }
  const list = $('comments-list'); list.replaceChildren();
  const comments = feedback.comments.filter(c => c.requirementId === state.selected).sort((a, b) => (a.status === 'resolved') - (b.status === 'resolved') || milliseconds(a.createdAt) - milliseconds(b.createdAt));
  $('comments-heading').textContent = `Замечания · ${comments.length}`;
  if (!comments.length) list.append(el('p', 'muted', 'Замечаний пока нет.'));
  for (const comment of comments) {
    const node = el('div', `comment ${comment.status}`); node.dataset.commentId = comment.id;
    node.append(el('div', 'comment-meta', `${labels[comment.status]} · Rev ${comment.reportRevision} · Создано ${date(comment.createdAt)} · Изменено ${date(comment.updatedAt)}`));
    node.append(el('p', 'comment-text', comment.text), el('small', '', `#${comment.id}`));
    const editing = drafts.get(draftKey('edit', comment.id));
    if (editing) { node.append(editing.node); updateDraft(editing); }
    else {
      const actions = el('div', 'actions');
      actions.append(button('Редактировать', () => {
        const draft = draftForm('edit', comment.id, comment.text); draft.ctx = versions(); renderFeedback(); draft.control.focus();
      }), button(comment.status === 'open' ? 'Разрешить' : 'Открыть снова', () => mutate({ session: state.session, ctx: versions() }, 'PATCH', `comments/${comment.id}`, { status: comment.status === 'open' ? 'resolved' : 'open' })));
      for (const action of actions.children) action.disabled = state.saving;
      node.append(actions);
    }
    list.append(node);
  }
  const slot = $('new-comment-slot'); slot.replaceChildren();
  if (r) { const draft = draftForm('new', r.id); slot.append(draft.node); updateDraft(draft); }
  else {
    const draft = drafts.get(draftKey('new', state.selected));
    if (draft?.control.value) { slot.append(draft.node); updateDraft(draft); }
  }
}
function applySnapshot(snapshot) {
  const old = state.snapshot;
  snapshot = { ...snapshot, workflow: snapshot.workflow ?? old?.workflow, gate: snapshot.gate ?? old?.gate };
  if (old?.workflow && snapshot.workflow?.version < old.workflow.version) return;
  if (old && (snapshot.report.revision < old.report.revision || snapshot.feedback.version < old.feedback.version)) return;
  const reportChanged = !old || snapshot.report.revision !== old.report.revision;
  const feedbackChanged = !old || snapshot.feedback.version !== old.feedback.version;
  state.snapshot = snapshot;
  renderWorkflow();
  if (!state.selected || (!snapshot.report.requirements.some(r => r.id === state.selected) && !removedRequirements().has(state.selected))) state.selected = snapshot.report.requirements[0].id;
  $('workspace').hidden = false; $('session-home').hidden = true;
  if (reportChanged || feedbackChanged) preserveUI(() => {
    if (reportChanged) { renderInfo(); renderRequirement(); }
    renderList(); renderFeedback();
  });
  if (old && reportChanged) notice(`Опубликована Rev ${snapshot.report.revision}. Предыдущие оценки требуют повторной проверки. Проверьте открытые черновики.`);
}
async function refresh() {
  if (state.saving) return false;
  if (refreshing) {
    if (refreshEpoch === state.epoch) return refreshing;
    await refreshing;
    return refresh();
  }
  const epoch = state.epoch, session = state.session;
  const task = (async () => {
    try {
      const results = await Promise.allSettled([api('/api/sessions'), session ? api(`/api/sessions/${encodeURIComponent(session)}`) : Promise.resolve(null)]);
      for (const result of results) if (result.status === 'rejected') throw result.reason;
      const [listing, snapshot] = results.map(result => result.value);
      if (epoch !== state.epoch || session !== state.session) return false;
      const sessionsChanged = !sessionsRendered || JSON.stringify(listing.sessions) !== JSON.stringify(state.sessions);
      state.sessions = listing.sessions;
      if (sessionsChanged) preserveUI(renderSessions);
      $('token-form').hidden = true;
      if (snapshot) applySnapshot(snapshot);
      else { $('session-home').hidden = false; $('workspace').hidden = true; }
      connection(true, `На связи · ${new Date().toLocaleTimeString('ru-RU')}`);
      return true;
    } catch (error) {
      if (epoch !== state.epoch) return false;
      if (error.status === 401) $('token-form').hidden = false;
      connection(false, error.status === 401 ? 'Нужен токен доступа' : 'Нет связи / данные могли устареть');
      notice(error.status === 404 ? 'Сессия не найдена. Выберите другой отчёт.' : error.status === 401 ? 'Введите токен доступа к API.' : `Не удалось обновить данные: ${error.message}`, true);
      return false;
    }
  })();
  refreshing = task; refreshEpoch = epoch;
  try { return await task; } finally { if (refreshing === task) refreshing = undefined; }
}
async function mutate(draft, method, suffix, fields) {
  if (state.saving) return false;
  const session = draft.session; draft.ctx ??= versions();
  state.saving = true; state.epoch++; draft.busy = true;
  preserveUI(renderFeedback);
  try {
    const feedback = await api(`/api/sessions/${encodeURIComponent(session)}/${suffix}`, { method, body: JSON.stringify({ ...draft.ctx, ...fields }) });
    if (session === state.session && state.snapshot) {
      applySnapshot({ report: state.snapshot.report, feedback });
      notice('Сохранено на сервере.'); connection(true, 'На связи · сохранено');
    }
    return true;
  } catch (error) {
    draft.blocked = true; draft.uncertain = !error.status || error.status >= 500;
    if (error.status === 401 && session === state.session) $('token-form').hidden = false;
    notice(error.status === 409 ? 'Конфликт версий. Данные будут обновлены; проверьте черновик и явно повторите действие.' : `Не удалось подтвердить сохранение. Черновик сохранён. ${error.message}`, true);
    if (draft.uncertain) connection(false, 'Нет подтверждения сохранения');
    return false;
  } finally {
    state.saving = false; draft.busy = false;
    if (state.snapshot) { preserveUI(renderFeedback); renderWorkflow(); }
    await refresh();
  }
}
async function saveDraft(draft) {
  if (!state.snapshot || draft.session !== state.session || draft.busy || state.saving || draft.blocked || draft.uncertain || differs(draft.ctx) || draft.openedRevision !== state.snapshot.report.revision) return;
  if (draft.type !== 'edit' && !state.snapshot.report.requirements.some(r => r.id === draft.id)) return;
  const value = draft.control.value;
  if (draft.type !== 'review' && !value.trim()) { draft.result.textContent = 'Введите текст замечания.'; return; }
  if (draft.type !== 'review' && [...value].length > 4000) { draft.result.textContent = 'Замечание должно содержать не более 4000 символов.'; return; }
  const suffix = draft.type === 'new' ? 'comments' : draft.type === 'edit' ? `comments/${draft.id}` : `reviews/${draft.id}`;
  const ok = await mutate(draft, draft.type === 'new' ? 'POST' : draft.type === 'edit' ? 'PATCH' : 'PUT', suffix, draft.type === 'review' ? { status: value } : { ...(draft.type === 'new' ? { requirementId: draft.id } : {}), text: value });
  if (ok) {
    if (draft.type === 'edit') drafts.delete(draft.key);
    else { if (draft.type === 'new') draft.control.value = ''; draft.openedRevision = draft.ctx.expectedReportRevision; draft.ctx = null; draft.blocked = false; draft.uncertain = false; draft.result.textContent = 'Сохранено на сервере.'; }
    if (draft.session === state.session) { preserveUI(renderFeedback); renderWorkflow(); }
  } else updateDraft(draft);
}
function selectRequirement(id) {
  state.selected = id; renderList(); renderRequirement(); renderFeedback();
}
async function selectSession(id, updateUrl = true) {
  state.session = id; state.snapshot = null; state.selected = ''; state.epoch++;
  renderSessions();
  if (updateUrl) history.pushState(null, '', id ? `/?session=${encodeURIComponent(id)}` : '/');
  $('workspace').hidden = true; $('session-home').hidden = Boolean(id); notice('');
  connection(false, 'Загрузка…'); await refresh();
}
$('session-select').addEventListener('change', event => selectSession(event.target.value));
$('token-form').addEventListener('submit', async event => { event.preventDefault(); state.token = $('token').value; $('token').value = ''; state.epoch++; notice(''); await refresh(); });
window.addEventListener('popstate', () => selectSession(new URLSearchParams(location.search).get('session') || '', false));
await refresh();
async function poll() { await refresh(); setTimeout(poll, 3000); }
setTimeout(poll, 3000);
