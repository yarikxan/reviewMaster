# ReviewMaster — MCP implementation report

Дата текущего этапа: 1 декабря 2026 года. Среда: Windows, Node.js 26.12.1, Git, Codex CLI 0.165.0-alpha.1.2. **Серверная MCP-интеграция реализована; реальный Codex E2E не подтверждён из-за отсутствия авторизации CLI. Агентская конфигурация не переключалась.** Ниже после текущего отчёта сохранён исторический отчёт Human-in-the-loop этапа от 30 ноября; его цифры тестов/зависимостей относятся к тому этапу.

## Исследование и исходное состояние

Изучены README, AGENT-INTEGRATION, SERVICE-SETUP, прежний IMPLEMENTATION-REPORT/TODO, package.json, server API/storage/workflow/validation/locks, agent-client/ensure-server, review/baseline helpers и tests, SKILL.md, references/analysis/baseline/contract/workflow/evals, HOOKS.md, Bridge и JSON schemas. Пользовательских AGENTS.md в checkout не найдено; фактически установленные hooks недоступны и не исследовались как будто их реализация известна.

Исходный `npm test` не стартовал: локальная NVM policy NVM4306 отвергла существующий npm entrypoint. `node --test` выполнил тот же набор: **149 tests, 148 pass, 0 fail, 1 skipped** (Windows file symlink privilege). Для установки новых зависимостей использована отдельная integrity-checked копия npm из официального registry в игнорируемом `.test-artifacts`, с cache внутри workspace и `--ignore-scripts`; NVM trust/configuration и системные permissions не менялись.

Фактические границы до изменения:

| Компонент | Существовавшие гарантии/эффекты |
|---|---|
| review helper | Только здесь были actual Git before/after extraction, exact snippets, baseline reconciliation, expected feedback preflight, GET publication confirmation и managed/manual preflight. Требовал Git/source FS; prepare писал private report, baseline commands — локальные snapshots |
| baseline helper | Immutable original snapshot и numbered append events, stable IDs/provenance, canonical worktree binding, optimistic version, exclusive hard links; genuine human authorization semantic, не cryptographic |
| REST/Storage/Workflow | Report/Feedback schemas/semantic invariants, server locks/queues, revision/idempotency, human decisions, immutable submissions, report/workflow journal/recovery; исходники и baseline сервер не читал |
| Race | expectedFeedbackVersion ordinary publication проверялся в CLI **до** PUT, но отсутствовал в серверной критической секции. Concurrent human feedback мог пройти между проверкой и записью |
| Bridge | Exact saved Codex thread, trusted env, exclusive-use/profile opt-in, controller/session locks, cap/cancel/uncertain execution recovery; только Bridge подтверждает successful process completion |
| Совместимость | Helper отдельно копируется полным каталогом, приложение ищется через AGENT_REVIEW_APP_DIR. Изменение его relative imports, stdout/CLI arguments или безусловное требование MCP в Bridge сломало бы старые установки |

## Реализовано и решения

- 13 semantic MCP tools, stdio child process, официальный server SDK 2.4.0; client SDK — только dev dependency. Проверены официальные SDK/Codex docs и фактический CLI help/version/auth. Отдельная версия MCP contract=1; v1 документов не менялась.
- Общий Agent Service с объектными аргументами, результатами и классифицированными errors, без argv/stdout/process exit. CLI стал тонким parser/serializer. Реализация намеренно живёт в portable helper directory, root agent-service даёт public import; evidence/baseline/publication не дублируются.
- Exact implementation before/after и отдельные context references проверяются/заполняются по реальным источникам. Schema, stable baseline inventory/baseCommit, revision/workflow guards и GET confirmation сохранены. MCP требует actual app schema и persisted baseline; legacy CLI без baseline по-прежнему предупреждает.
- X-Review-Expected-Feedback-Version сравнивается под server session lock; ordinary live version, submitted immutable version. Identical replay сохранён; legacy REST без header поддержан с явно указанным ограничением. MCP проверяет health capability. Cancellation между preflight и PUT/agent-status блокируется сервером.
- Append-only operation receipts: pending до side effect, terminal after verification/confirmation, атомарное exclusive publication, concurrent sequence CAS. Разделены serverConfirmed и local handoff; lost reply/disk errors/Git mutation не возвращают success. Deterministic checker доступен будущим hooks без LLM.
- Fingerprint staged/unstaged/untracked/uncited tracked state, HEAD/branch/index, точных file bytes/modes с double sampling; canonical report/baseline digests. Проверяется вокруг publication/receipt. Изменение данных между этапами делает handoff uncertain. Input report читается один раз в память, чтобы повторное открытие пути не подменяло проверенный payload.
- Trusted exact workspace allowlist, private artifact directory, no model-controlled origin/appDir/runId, canonical paths и link checks, bounded handle I/O, no-follow где поддерживается, inode/metadata rechecks, exclusive writes. Large snapshots возвращаются private path/bytes/hash без truncation. Git fsmonitor отключён в фиксированных read commands, чтобы repository config не запускал fsmonitor helper.
- Bridge integrationMode=cli по умолчанию, opt-in mcp + private artifactDir; trusted env forwarding и MCP-only instructions без автоматического HTTP fallback. Execution locks/caps/cancel/recovery/finalization сохранены.

## Созданные файлы

| Файл | Назначение |
|---|---|
| agent-service/index.mjs | Public exports общего portable сервиса и deterministic verification API |
| agent-service/access.mjs | Trusted workspace/artifacts/session boundaries и private snapshot export |
| agent/implementation-review/scripts/service.mjs | Единственная реализация application operations для CLI/MCP |
| agent/implementation-review/scripts/files.mjs | Бounded private file I/O, no-follow/inode checks, exclusive output |
| agent/implementation-review/scripts/fingerprint.mjs | Детерминированный Git/worktree fingerprint и canonical document digests |
| agent/implementation-review/scripts/receipts.mjs | Atomic append journal, scope и verification для будущих hooks |
| mcp/index.mjs | SDK stdio entry, schemas, structured results/errors, shutdown |
| mcp/tools.mjs | Semantic mapping, context/path policy, compact output и safe diagnostics |
| mcp/schemas.mjs | Версионированный runtime input/output contract и per-tool state/retry metadata |
| schemas/mcp-tools.json | Сгенерированный точный machine-readable contract |
| scripts/mcp-contract.mjs | Export того же контракта, который использует сервер |
| scripts/check-receipt.mjs | Deterministic hook CLI, exit 0 только valid=true |
| examples/codex-mcp.toml | Обезличенный пример forward environment, не установленная конфигурация |
| tests/fixtures/mcp-fixture.mjs | Изолированный Git/HTTP/storage + настоящий subprocess MCP client |
| tests/mcp.test.mjs | Wire contract, полный workflow, paths, concurrency, multi-repo, large snapshots |
| tests/agent-service.test.mjs | Atomic feedback race, lost response, Git/receipt failure, cancellation, LAN startup |
| MCP-CONTRACT.md | Нормативные schemas/semantics/security/receipts/fingerprint/operations |
| MCP-AGENT-HANDOFF.md | Самодостаточная передача отдельной задаче агентской настройки |

## Изменённые файлы

| Файл | Изменение |
|---|---|
| agent/implementation-review/scripts/review.mjs | Тонкий адаптер с прежними командами/аргументами, JSON stdout и exit 1 на ошибках |
| agent/implementation-review/scripts/baseline.mjs | Explicit dataDir/warnings/options, reusable write-once, bounded reads; прежние snapshots/events совместимы |
| server/api.mjs | Header expected feedback forwarding и capability response header без изменения health body |
| server/storage.mjs | Parse precondition и atomic version comparison под существующей session lock |
| server/workflow.mjs | Server-side cancellation guard, exact manual context, managed verifying guard |
| bridge/config.mjs | Validate integrationMode/artifactDir, default cli |
| bridge/codex-executor.mjs | Mode-specific instructions и trusted runtime env для resumed MCP |
| bridge/bridge.mjs | Проверка actual receipt/baseline/Git/report после успешного exit в MCP-режиме; HTTP-only publication не подтверждает handoff |
| schemas/bridge-config.schema.json | Необязательные integrationMode/artifactDir, schemaVersion сохранён |
| examples/bridge.config.json | Явный совместимый integrationMode=cli |
| package.json, package-lock.json | Pinned SDK server/client, npm mcp и mcp:contract scripts |
| tests/codex-adapter.test.mjs | Дополнительная проверка mode/env/permissions с нативным subprocess stub |
| README.md, AGENT-INTEGRATION.md, SERVICE-SETUP.md | Запуск, миграция, limitations, atomic precondition и links на контракт/handoff |
| IMPLEMENTATION-REPORT.md | Этот фактический отчёт, file inventory, tests и ограничения |

SKILL.md, методологические references, AGENTS.example.md, HOOKS.md, пользовательские AGENTS/config/hooks/глобальные правила, Web UI и Report/Feedback/Submission/workflow schemas не изменялись. TODO для Compound Engineering/re-review optimization не реализовывался. Commit/push/merge/deploy/login/service installation не выполнялись.

## Тестирование MCP этапа

Итоговый полный прогон: `node --test` — **169 tests, 168 pass, 0 fail, 1 skipped**, 67.7 секунды. Исходные tests не удалялись/не ослаблялись. File-symlink skip обусловлен Windows privilege; junction escape покрыт отдельным проходящим тестом.

Выполнены `node --test agent/implementation-review/scripts/review.test.mjs agent/implementation-review/scripts/baseline.test.mjs`, `node --test tests/mcp.test.mjs`, `node --test tests/agent-service.test.mjs`, полные `node --test`. Схемы генерируются `node scripts/mcp-contract.mjs`; contract test сравнивает export/runtime/checked-in JSON и компилирует input/output schemas. `node --check` для всех application/helper/Bridge/test `.mjs` и `git diff --check` завершились успешно. `npm ls --omit=dev` через отдельную локальную копию npm подтвердил runtime dependency tree.

| Область | Фактически проверено |
|---|---|
| MCP wire | Настоящий SDK client → subprocess stdio: initialization/discovery всех 13 tools, legacy/modern protocol, input/output schemas, invalid args, classified errors, unknown/forbidden tool, EOF и SIGTERM без stdout noise |
| Полный integration | Baseline → repo edit → prepare actual before/after/context → verify → PUT/GET → human API comment/submit → immutable snapshot → authorized managed resume → verifying → next revision с newer live feedback → Bridge server-side finish |
| Concurrency | Разные reports на одной revision, identical replay, optimistic baseline append, parallel receipt CAS, global install с двумя exact allowlisted repos и изоляцией scopes; исходные OS-process storage/Bridge locks сохранены |
| Security | Absolute/traversal/outside paths, junction escape, wrong session/submission/run, unauthorized managed create/verifying, oversize input, no secret/path-content leakage, отсутствие arbitrary tools, недоступный LAN не стартует локальную замену |
| Recovery | Lost PUT response после actual save, restart MCP/exact replay без дополнительного PUT, changed Git during PUT/receipt и после publication, simulated receipt I/O failure с serverConfirmed=true, cancellation между preflight и PUT/status |
| Bridge MCP completion | Реальный ReviewBridge controller с тестовым executor callback принимает matching MCP receipt после exit и отвергает HTTP-only publication. Это тест orchestration, не реального Codex |
| Compatibility | Старые REST/storage/schema/diff/lifecycle/ensure/Bridge/CLI tests, unchanged v1 documents; Bridge cli default и original sandbox/approval argv сохранены. UI assets не менялись; новый визуальный browser E2E не запускался |
| Token efficiency | 100-requirement report >64 KiB остаётся в private artifact; compact result содержит точные bytes/hash/path и полный inventory без усечения |
| Document bounds | Oversized input отклоняется; evidence expansion ограничена до накопления большого prepared JSON, выходной файл при превышении 5 MiB не создаётся |

**Real Codex:** выполнены `codex --version`, `codex exec resume --help`, `codex login status`. CLI не авторизован; model-backed initial/resume E2E не выполнялся. Stub/fake executor и SDK client tests не выдаются за него. Пользовательские настройки ради smoke не менялись.

## Безопасность, совместимость и оставшиеся действия

Receipts не подписаны, semantic completeness и подлинность baseline authorization не доказываются; MCP не изолирует агента от его других tools. Общий REST bearer не разделяет human/agent roles, HTTP LAN не шифрует данные. Legacy clients без нового precondition header сохраняют прежнюю feedback race. Node не даёт переносимого openat capability: приватные roots/ACL и отсутствие недоверенного конкурентного writer остаются обязательными. Fingerprint fail closed на submodules/symlink entries/больших source files; ignored untracked не входят, ignored evidence sources запрещены. Если runtime turnId неизвестен, receipts честно имеют session-worktree scope вместо выдуманного turn-level proof.

Изменения совместимости, необходимые для проверяемого handoff: helper теперь требует Git fingerprint для successful write/verify/publish receipts и отклоняет неподдерживаемые repo entries; context snippets теперь тоже actual-code checked. Значимые прежние результаты CLI сохранены с дополнительными receipt fields. Managed alreadyPublished разрешён только активному run; completed/cancelled resume больше не считается разрешением продолжать. Полная human/code/source isolation, аппаратная power-loss durability и protection от same-user tampering не заявляются.

Незавершённое: отдельный агент обновляет **фактические** Skills/AGENTS/hooks/Codex MCP config, обеспечивает trusted identities/roots/env_vars, начинает hooks в warn-only; после локального Codex login проводит изолированный реальный initial+exact resume/Bridge cancellation/sandbox E2E, затем безопасно включает mcp mode. Node 22/другие ОС, физический второй LAN device и real power loss отдельно не проверены. Точный порядок и rollback — [MCP-AGENT-HANDOFF.md](MCP-AGENT-HANDOFF.md).

## Архив: Human-in-the-loop этап 30 ноября

Дата: 30 ноября 2026 года. Среда проверки: Windows, Node.js 26.12.1, Codex CLI 0.165.0-alpha.1.2. Изменения выполнены в существующем Node HTTP/static frontend приложении без новых runtime-зависимостей. AGENTS.md, implementation-review skill и hooks не изменялись. Commit/push/merge/deploy, установка сервисов, login, изменения firewall и системных политик не выполнялись.

## Реализованная функциональность

- GET /api/health с service/status/apiVersion, прежними Bearer/Host/Origin и без чувствительных данных. Сервер начинает слушать после инициализации и восстановления журналов опубликованных сессий.
- Идемпотентный detached запуск через scripts/ensure-server.mjs: существующий/ручной сервер, конкурирующие ensure, занятый чужой порт, неверная конфигурация/токен, перезапуск после остановки. Отдельный server.lock на data dir.
- Workflow v1 и Submission v1, строгие JSON Schema, явная программная таблица переходов. Существующие сессии лениво получают awaiting_review без подключения автоматики. Report/Feedback v1 и побайтное сохранение feedback при новой ревизии сохранены.
- Human Approval Gate: отдельное завершение ревью approve/request_changes, optimistic concurrency, идемпотентный UUID, immutable snapshot полного текущего report/feedback, запрет принятия без текущих accepted/при открытых комментариях, включая удалённые требования. Комментарии сами по себе агента не запускают.
- Межпроцессные locks поверх существующей Promise-очереди и redo journal для submission/workflow и report/workflow. Чтения/мутации восстанавливают недописанную транзакцию; неоднозначные/corrupt данные сохраняются с ошибкой.
- UI: состояние, итерация, revision, submission, время, диагностика; две кнопки завершения с причинами блокировки; disable/cancel/retry; неопределённая отправка повторяется с тем же UUID; черновики, polling, конфликт версий и актуализация оценок сохранены. Новые замечания после отправки явно не входят в текущий snapshot.
- Review Bridge вне HTTP: доверенная локальная регистрация, canonical workspace allowlist, ограниченные launch profiles, disabled по умолчанию, точное ручное разрешение submission либо явный exclusive-use automatic режим, последовательный worker и глобальный controller.lock.
- FakeExecutor и изолированный Codex CLI adapter: точный saved UUID, stdin JSON context, environment credentials, shell=false, без bypass/расширения roots. Приватные записи запусков с PID/временами/exitCode, без токенов и вывода Codex. Верификация новой публикации до возврата awaiting_review.
- Отмена очереди, запрос прерывания активного процесса, ручной retry, лимит автоматических итераций, conservative blocked recovery и локальный reconcile. Неопределённое внешнее выполнение не повторяется автоматически и блокирует worker до сверки.
- AGENT-INTEGRATION.md, SERVICE-SETUP.md, README, API/client examples, bridge config example, generator launchd plist, отдельный Codex resume probe. Native agent-client передаёт token внутри процесса, без secret в argv.

## Самостоятельные технические решения

1. Сохранены Node HTTP, статический UI, Ajv и файловая модель. Контроллер использует общий Storage локально; HTTP не предоставляет claim/finish/register или произвольные команды. Новый SDK/БД/очередь не нужны.
2. Межфайловая фиксация — маленький redo journal с полными будущими JSON, а не отдельная БД. Зафиксированный journal воспроизводится идемпотентно перед обслуживанием сессии. Immutable snapshot не перезаписывается даже при recovery.
3. Глобальный последовательный Bridge вместо параллельных исполнителей: все управляемые thread/деревья сериализованы. Вся очередь остановлена при неопределённом прежнем исполнителе, поскольку дерево может всё ещё изменяться.
4. Автоматика требует локального enabled + exclusiveUse + register. Без этого точное локальное once служит разрешением одной отправки. Надёжно определить активность ручного интерактивного Codex через CLI нельзя.
5. Связь report с submission/run хранится в workflow.publication и заголовках PUT; Report v1 остаётся прежним. Проверка process exit и публикации разделены. Агент может сообщать только фазу verifying.
6. Секреты только environment/HTTP headers внутри процессов. STDOUT/STDERR Codex дренируются, а не логируются. Для диагностики сохраняются только private PID/идентификаторы/времена/коды.
7. Отмена/timeout CLI считается uncertain: SIGINT не гарантирует переносимое graceful завершение потомков. Никакого автоматического rollback или слепого повторного запуска.
8. Выбран CLI, соответствующий минимальной задаче resume; SDK/App Server рассмотрены и отложены без добавления инфраструктуры. Официальные ссылки и проверенные локальные capabilities приведены в AGENT-INTEGRATION.md.

## Отклонения и уточнения контракта

- Регистрация ранних implementing/verifying до первого Report не требуется текущим API. Первый Report создаёт awaiting_review; implementing поддержан схемой/таблицей для расширения. Агент фиксирует исходные требования своей методологией.
- Привилегированные действия контроллера/регистрация — локальный JS Storage/CLI, без LAN endpoint. UI может только выключить, отменить, повторить известное завершённое выполнение. Включение и увеличение лимита — локально.
- При active run публикация сначала оставляет verifying. awaiting_review наступает лишь после подтверждения завершения процесса и корректной publication. Для ручного queued workflow достаточно правильного submission header.
- Ручной retry использует тот же snapshot и human iteration number, новый iterationId/runId. Лимит ограничивает human-итерации автоматического режима; точное локальное разрешение может его превысить.
- Неопределённое выполнение блокирует весь worker. Это намеренно консервативно; отдельные рабочие деревья не распараллеливаются.
- Полного архива ревизий нет. Snapshot содержит весь текущий Report и Feedback. Если требование было удалено до первой отправки и его старый Report не попал в snapshot, доступен сохранённый title/текст комментария, а не прежние code snippets/description. Для полного исторического контекста потребуется отдельное расширение хранения.
- Гарантируется восстановление процесса фиксации через journal; аппаратная exactly-once/durable power-loss гарантия для внешнего процесса и файловой системы не заявляется. Fsync каталогов вызывается на поддерживаемых POSIX FS, на Windows недоступен.

## Фактически выполненные тесты

**115 автоматических тестов пройдены, 0 failures, 0 skipped.** Команда `node --test --test-reporter=spec`. Все исходные 82 теста сохранены; один filesystem assertion актуализирован для нового workflow.json. Вся тестовая запись идёт во временные каталоги, реальные пользовательские отчёты не использовались.

| Область | Что подтверждено |
|---|---|
| Исходный MVP | Все contract, storage, API, diff и lifecycle tests; feedback persistence, stale/removed, XSS/path validation, лимиты, ошибки диска, реальный stop/start |
| Новые схемы/состояния | Strict workflow/submission и semantic identities, валидные JSON-примеры, полная матрица разрешённых/запрещённых переходов, legacy lazy initialization |
| Approval Gate | Комментарий не создаёт job; immutable snapshot после правки live feedback; UUID replay/conflict; разные expected-версии; конкурентные браузерные решения; approval conditions |
| Journal | Инъекции crash перед записью submission и workflow, восстановление report/workflow после записи report; corrupt journal и запрет произвольных путей |
| Bridge/FakeExecutor | Единственный claim, конкурирующие контроллеры, отдельные OS-процессы; success; no report/wrong revision/wrong session/start failure; restart uncertainty; replay потерянного ответа после publication; cancel/disable/retry; ручной режим; cap и exact local authorization |
| CLI transport | Реальный нативный subprocess-stub: точный thread UUID, argv/stdin/environment, sandbox/approval, отсутствие token в prompt/argv/metadata, PID/exitCode, launch failure/nonzero exit, conservative interruption |
| HTTP/client | Auth/Origin/методы health, managed run headers, verifying, отсутствие private registration в браузерных данных, запрет command/state injection; agent-client→реальный HTTP в subprocess |
| Запуск | Реальные detached Node-процессы, concurrent ensure, повтор, manual server, token mismatch, чужой port, dead lock after restart; incomplete/live locks не крадутся, stale reaper даёт timeout |
| Сервис | Генерация двух plist с отдельными argv, escaped XML paths, env-file вместо secret, без shell/установки |

Дополнительно выполнены `node --check` для frontend/CLI/probe/launchd scripts и `git diff --check`. npm wrapper заблокирован локальной NVM trust policy (NVM4306); системная политика не обходилась и не менялась. Тесты исполнялись напрямую установленным Node с уже имеющимися зависимостями.

Встроенный Chromium браузер проверен через computer-use на отдельной временной fixture: Rev 1 → создание комментария → явный submit → queued → FakeExecutor/Rev 2 → разрешение комментария и accepted человеком → completed. После reload completed, оценки и комментарий сохранены. Проверены причины недоступности кнопок и защита старой формы после новой revision. Скриншот: `.test-artifacts/screenshots/workflow-completed.jpg`. Тестовая вкладка закрыта, временный HTTP-процесс остановлен. Старый дополнительный Playwright smoke runner не запускался заново: его пакет в среде не установлен; это не выдаётся за проверку двух браузеров в этом изменении.

## Реальная интеграция Codex и непроверенные сценарии

Установленный CLI: **0.165.0-alpha.1.2**. Прочитаны официальные OpenAI non-interactive/CLI docs; выполнены --version, exec --help, exec resume --help, login status. Поддержка exact session ID/stdin подтверждена help. **login status = Not logged in**. scripts/codex-resume-probe.mjs завершился на auth preflight, без модельных запросов и без продолжения пользовательского thread.

Поэтому реальная Codex-интеграция **не объявляется полностью готовой**. Не проверены:

- Успешные initial exec + exact resume в этой версии/аккаунте, фактические sandbox/approval restrictions.
- Полный real skill→API→следующая revision workflow, доступ skill в noninteractive resume и публикация из sandbox.
- Автоматическое обновление уже открытого desktop/интерактивного Codex окна. Такое поведение не предполагается.
- Реальное прерывание Codex и его дочерних процессов, auth в фоне/LaunchAgent.
- Физическое второе устройство в LAN, firewall/VPN/AP isolation, TLS и реальные корпоративные сети.
- macOS launchctl installation/login/logout/reboot, Linux systemd и регистрация Windows Task Scheduler. Только генерация plist и Windows detached lifecycle проверены.
- Реальное power loss, аппаратный отказ, заполнение диска/антивирусные блокировки; network filesystems не поддержаны. Node 22 и другие браузеры/ОС в этой задаче не исполнялись.

Оставшаяся проверка: пользователь выполняет codex login → bridge check → scripts/codex-resume-probe.mjs в одноразовом repo → полный цикл с обновлённым skill в отдельном проекте → проверка cancellation/sandbox/desktop synchronization → затем явное включение trusted exclusiveUse и установка сервиса. Точные команды даны в AGENT-INTEGRATION.md и SERVICE-SETUP.md.

## Необходимые изменения агентской части

AGENT-INTEGRATION.md — самодостаточная публичная граница для параллельной задачи. Skill/инструкции должны:

1. Сохранять sessionId и requirement IDs с начала задачи.
2. Проверять health/ensure, публиковать первый Report и завершать turn после отчёта.
3. Применять локальную привязку только к сохранённому свободному Codex thread; не включать автоматизацию через браузер.
4. При resume читать immutable snapshot и использовать iteration/run identity из контекста/environment.
5. Выполнять проверки и публиковать ровно следующую revision с двумя headers; 409 разрешать чтением актуального состояния без перезаписи человеческих решений.
6. Не менять Feedback, не переносить accepted, не закрывать комментарии, не принимать реализацию, не выполнять commit/push/merge/deploy без отдельного разрешения.
7. После публикации завершать turn без модельного ожидания человека.

## Оставшиеся риски

Общий LAN Bearer не разделяет роли человека/агента: авторизованный клиент технически имеет общий API-доступ. Автозапуск усиливает последствия компрометации token, поэтому он выключен по умолчанию и разрешён только для доверенных локальных сессий. HTTP не шифрует token/исходники; необходима доверенная сеть.

Bridge не может гарантировать отсутствие ручного интерактивного исполнения; exclusiveUse — обязательное ограничение автоматического режима. Разные controlDir/машины не имеют общей блокировки. После crash PID может быть переиспользован: локальная сверка человека обязательна. Повреждённый lock или stale reaper может потребовать ручного восстановления при остановленных процессах. Отмена не возвращает рабочее дерево к прежнему состоянию.

Контракт, gate, storage и Bridge с fake executor готовы к интеграции параллельной агентской части. Пользовательский критерий с реальным Codex требует перечисленной проверки после CLI-авторизации.
