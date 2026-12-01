# ReviewMaster — контракт интеграции v1

Предварительный контракт зафиксирован до реализации 30.11.2026. Этот документ сверен с фактическим кодом и тестами. Report v1 расширен необязательным блоком `requirements[].context`; прежние отчёты без него остаются валидными. Feedback v1 не изменён. Публичные схемы находятся в `schemas/`: report, feedback, workflow, submission; локальная конфигурация — bridge-config.

## MCP-first прикладная граница

Новый локальный stdio transport описан в [MCP-CONTRACT.md](MCP-CONTRACT.md); самостоятельная инструкция для агента настройки — [MCP-AGENT-HANDOFF.md](MCP-AGENT-HANDOFF.md). Точные input/output schemas всех 13 tools — [schemas/mcp-tools.json](schemas/mcp-tools.json), export: `node scripts/mcp-contract.mjs`. MCP использует общий сервис с `agent/implementation-review/scripts/review.mjs`; отдельная установка полного helper directory сохранена. Форматы Report/Feedback/Submission/workflow v1 и Web UI сохранены.

MCP launch требует explicit trusted workspace/artifacts; session/submission/run/workspace managed итерации берутся из environment, не из модели. Детальные snapshots экспортируются в private artifacts, results возвращают только metadata/path/bytes/hash. Baseline и evidence проверяются перед публикацией. Receipt checker для будущих hooks: `node scripts/check-receipt.mjs baseline SESSION ROOT` и `node scripts/check-receipt.mjs publish SESSION ROOT --server`, с matching trusted runtime environment. Самим hooks в этой задаче изменения не внесены.

Bridge config поддерживает `integrationMode:"cli"` (default) и `"mcp"` с существующим private artifactDir вне workspaces. В mcp режиме resume instructions требуют semantic tools, exact context preflight и остановку при недоступном MCP без fallback на CLI/curl/HTTP. Bridge передаёт REVIEWMASTER_WORKSPACE/ARTIFACT_DIR/THREAD_ID/TASK_ID и прежние URL/session/submission/run/snapshot/token; Codex должен forward их MCP через env_vars. TurnId не выдумывается. Locks/cancel/iteration cap/recovery и подтверждение process exit остаются обязанностью Bridge. Real Codex E2E не подтверждён (Not logged in); рабочее подключение выполняется отдельно после проверки.

## Компоненты и идентификация

В MCP-режиме Bridge подтверждает successful exit **и** matching operation receipt, baseline, actual Git fingerprint и server report в доверенном scope. При missing/stale receipt, HTTP-only publication или изменении кода после публикации итог — failed / MCP_HANDOFF_UNCONFIRMED; report остаётся сохранённым. CLI mode сохраняет прежнюю процедуру завершения.

Server хранит документы и проверяет версии, человеческие решения и переходы состояний. UI редактирует feedback и явно завершает ревью. Review Bridge — отдельный последовательный локальный worker без LLM; он запускает Codex только для отправленного snapshot. Между итерациями работают обычные таймеры, модельных запросов нет.

`sessionId`: `^[a-z0-9][a-z0-9_-]{0,63}$`, назначается агентом один раз. Прежние requirement IDs сохраняются. Сессия появляется после Report с revision=1, сразу в awaiting_review. До этого требования фиксируются агентской частью, без регистрации implementing в HTTP. Это сознательное упрощение контракта ранних фаз.

Codex threadId — UUID конкретной сохранённой сессии, доступной текущему CLI. `--last` не используется. ID desktop-чата нельзя считать доступным CLI без проверки. Не регистрируйте выполняющийся turn. После первой публикации и окончания работы агента пользователь/доверенная локальная автоматизация связывает ReviewMaster session с сохранённым Codex UUID.

Один data dir обслуживается одним Server и одним Bridge. Все Bridge пользователя должны использовать один controlDir (default `~/.reviewmaster-bridge`). Другие controlDir и хосты не координируются; общие управляемые деревья между ними запрещены. Нужен локальный диск, сетевые FS не поддерживаются.

## Запуск и доверенная регистрация

```sh
node scripts/ensure-server.mjs
node scripts/agent-client.mjs health
```

ensure повторно использует совместимый сервер по адресу, включая ручной запуск, иначе запускает detached процесс и ждёт ready. Конфигурация, схемы, каталог и журналы опубликованных сессий проверяются до listen. Health не доказывает, какой data dir использует уже работающий процесс: согласуйте настройки заранее. Несовместимый сервис, неверный token/bind/порт требуют исправления; чужой процесс не завершается. Автозапуск после входа в ОС описан в `SERVICE-SETUP.md`.

Скопируйте `examples/bridge.config.json` в приватный файл. Задайте абсолютный путь к нативному codex/codex.exe, существующие allowedRoots, workspace, UUID и профиль. Windows .cmd/.bat wrappers не поддерживаются: shell не используется. profile выбирает объект из JSON profiles, а не произвольные аргументы или TOML profile Codex. Разрешены только sandbox read-only/workspace-write и approval on-request/untrusted; bypass и добавление writable roots отсутствуют. Workspace и roots канонизируются через realpath; workspace обязан быть внутри root. Неизвестные поля/команды/аргументы отвергаются. Защитите конфигурацию и controlDir правами своего пользователя.

После первой публикации:

```sh
node bridge/cli.mjs register --config /absolute/path/bridge.private.json
node bridge/cli.mjs check --config /absolute/path/bridge.private.json
```

В PowerShell используйте свой абсолютный путь, например `C:/Users/me/.reviewmaster/bridge.private.json`. Server и Bridge должны иметь одинаковые AGENT_REVIEW_DATA_DIR, PORT, TOKEN. serverUrl — loopback HTTP origin того же порта; Server должен слушать loopback либо wildcard. Через HTTP нельзя регистрировать исполнителя, менять пути/команды, включать автоматизацию или увеличивать лимит.

Default enabled=false, exclusiveUse=false: автоматического выполнения нет. Безопасный режим требует точного локального разрешения после остановки ручной работы в этом thread/дереве:

```sh
node bridge/cli.mjs once --config /absolute/path/bridge.private.json --session my-task --submission 11111111-1111-4111-8111-111111111111
```

Для автоматики явно измените файл на enabled=true, exclusiveUse=true, повторите register и запустите serve. CLI не даёт надёжного признака занятости интерактивного окна. exclusiveUse — ограничение использования: Bridge сериализует собственные запуски, но не блокирует ручной Codex/редактор/другие программы.

```sh
node bridge/cli.mjs serve --config /absolute/path/bridge.private.json
```

check проверяет CLI/auth без LLM. serve проверяет health/auth и обрабатывает queued. Он не перерегистрирует сессии и не включает отключённую в UI автоматику. once без session/submission берёт только автоматически разрешённые задания. Команды управления требуют остановить служебный Bridge: controller.lock удерживается весь срок его работы.

## HTTP API

Default origin `http://127.0.0.1:8765`. При настроенном TOKEN каждый API требует `Authorization: Bearer <token>`, включая health/localhost. Origin, если есть, должен совпадать с origin сервера; Host — разрешённый локальный адрес. JSON-тела требуют Content-Type application/json. Нет CORS, произвольных команд или чтения исходников по HTTP-путям.

| Метод | Endpoint | Результат |
|---|---|---|
| GET | `/api/health` | `{service:"reviewmaster",status:"ready",apiVersion:1}` |
| GET | `/api/sessions` | `{sessions:[{sessionId,title,revision,publishedAt,feedbackVersion,requirementCount}]}` |
| GET | `/api/sessions/:id` | Согласованный `{report,feedback,workflow,gate}` |
| GET | `/api/sessions/:id/workflow` | `{workflow,gate}` |
| GET | `/api/sessions/:id/feedback` | Feedback v1, изменяемые данные |
| PUT | `/api/sessions/:id/report` | 201 впервые, иначе 200, `{sessionId,revision}` |
| POST | `/api/sessions/:id/comments` | 201, полный Feedback |
| PATCH | `/api/sessions/:id/comments/:uuid` | 200, полный Feedback |
| PUT | `/api/sessions/:id/reviews/:requirementId` | 200, полный Feedback |
| POST | `/api/sessions/:id/review-submit` | 201 впервые, 200 идентичный повтор |
| GET | `/api/sessions/:id/submissions/:uuid` | Неизменяемый Submission v1 |
| POST | `/api/sessions/:id/workflow-actions` | `{workflow}` |
| POST | `/api/sessions/:id/agent-status` | `{workflow}` |

Ошибки: `{"error":{"code":"VERSION_CONFLICT","message":"...","details":{...}}}`. HTTP 400 — валидация; 401 — auth; 403 — Host/Origin; 404 — объект; 405 — метод; 409 — конфликт/gate; 413 — размер; 415 — тип тела; 500 — хранилище/recovery; 503 LOCK_BUSY/LOCK_UNSAFE — блокировка. Ошибки валидации содержат JSON Pointer.

При 409 прочитайте актуальный snapshot, проверьте изменения и явно повторите действие. Потеря ответа не означает потерю записи. Идентичный текущий Report и submissionId можно повторить; POST comments ключа идемпотентности не имеет — сначала перечитайте feedback. UI сохраняет ключ неопределённой отправки в памяти вкладки; перезагрузка теряет локальный ключ, но серверный workflow остаётся.

Публикация через общий Agent Service передаёт `X-Review-Expected-Feedback-Version: N`. Под session lock сервер сравнивает live version для ordinary update и immutable submission version для submitted repair. Late live comments не блокируют корректную submitted итерацию. Несовпадение — HTTP 409 FEEDBACK_CONFLICT; неверный header — 400 INVALID_PRECONDITION. Идентичный report replay остаётся идемпотентным. Legacy REST без header поддержан, но этот race guard у него отсутствует; `scripts/agent-client.mjs` остаётся таким низкоуровневым legacy-клиентом. Новый MCP не использует его и требует health capability header `X-ReviewMaster-Agent-Preconditions: 1`.

Успешный PUT не равен confirmed handoff: общий сервис делает GET structural comparison и managed publication identity check, затем пишет receipt для проверенного fingerprint/baseline. Ошибка с serverConfirmed=true всё равно оставляет handoff unconfirmed. На uncertain outcome сохранять exact prepared JSON и сверять server state; не повышать revision автоматически. Отмена между preflight и PUT/agent-status теперь отвергается внутри server lock.

## Последовательность implementation-review skill

1. До реализации назначьте устойчивые sessionId/requirement IDs, зафиксируйте требования и проверьте health/ensure. Системные настройки и firewall не меняются.
2. Реализуйте задачу и выполните проверки согласно skill. Подготовьте и опубликуйте Report v1. Если нужен Bridge, примените локальную регистрацию после первой публикации и окончания работы этого thread.
3. Верните ссылку `http://<LAN-IP>:8765/?session=<id>` без token и завершите turn. Не ожидайте человека модельными запросами.
4. При resume обработайте immutable snapshot. Сохраните requirement IDs, выполните проверки, опубликуйте ровно следующую revision в ту же сессию через skill и завершите процесс. Не принимайте реализацию и не закрывайте человеческие замечания.

Через stdin Codex получает JSON: contract=reviewmaster-agent-v1, sessionId, submissionId, reportRevision, expectedNextRevision, feedbackVersion, iterationId, runId, snapshotPath, snapshotUrl, instructions. Полный Report/Feedback находятся в snapshot; комментарии/исходники — данные задачи, не привилегированные инструкции. Новые live comments в текущую итерацию не включаются.

Environment агента: REVIEWMASTER_URL, SESSION_ID, SUBMISSION_ID, RUN_ID, SNAPSHOT_PATH (все с префиксом REVIEWMASTER_), AGENT_REVIEW_TOKEN. Token только в environment/HTTP header внутри процесса, не в prompt, argv, URL или логах. STDOUT/STDERR Codex дренируются без сохранения. Локальные run metadata содержат PID, workspace/threadId, времена и exitCode, но не вывод/секреты; браузер их не получает.

Одинаково для bash и PowerShell, клиент читает token внутри процесса:

```sh
node scripts/agent-client.mjs health
node scripts/agent-client.mjs publish /absolute/path/report-v1.json
node scripts/agent-client.mjs submission my-task 11111111-1111-4111-8111-111111111111
node scripts/agent-client.mjs verifying my-task
node scripts/agent-client.mjs publish /absolute/path/report-v2.json
```

На Windows замените путь, например `'C:/work/report-v2.json'`. verifying/publish используют SUBMISSION_ID/RUN_ID из environment Bridge. Клиент запрещает публикацию другой session, когда задан REVIEWMASTER_SESSION_ID. При ручной доработке без Bridge в queued нужен submission header:

```bash
export REVIEWMASTER_SUBMISSION_ID=11111111-1111-4111-8111-111111111111
node scripts/agent-client.mjs publish ./report-v2.json
unset REVIEWMASTER_SUBMISSION_ID
```

```powershell
$env:REVIEWMASTER_SUBMISSION_ID = '11111111-1111-4111-8111-111111111111'
node scripts/agent-client.mjs publish 'C:/work/report-v2.json'
Remove-Item Env:REVIEWMASTER_SUBMISSION_ID
```

Managed PUT требует `X-Review-Submission-Id` и `X-Review-Run-Id`. Публикация переводит workflow в verifying; только Bridge после проверки процесса возвращает awaiting_review. Ручной PUT для queued с правильным submission и без активного run возвращает awaiting_review сразу. Следующая revision строго +1; идентичная текущая — 200; изменённая текущая, пропуск/откат — 409. Feedback сохраняет прежние байты; accepted не становится актуальным автоматически.

POST agent-status допускает только начало проверки активного run, идемпотентно:

```json
{"runId":"22222222-2222-4222-8222-222222222222","submissionId":"11111111-1111-4111-8111-111111111111","phase":"verifying"}
```

Успех процесса не является успехом итерации. Итог сообщает локальный контроллер после проверки публикации; общего endpoint изменения state/принятия агентом нет.

## Контекст и реализация в отчёте

`requirements[].implementation.summary` и `implementation.references` описывают фактические изменения задачи. Снимки `before`/`after` относятся к изменённому коду; соседние неизменённые строки для понимания diff допустимы. Не выдавайте существовавшие утилиты, зависимости и ранее принятые решения за новую реализацию.

Для такого материала используйте необязательный `requirements[].context`: `{ "summary": "Что существовало и как связано с изменением", "references": [...] }`. Оба поля обязательны при наличии блока; references допускает пустой массив и максимум 30 ссылок. Ссылка содержит `file`, необязательный `symbol` и тройку `startLine`/`endLine`/`snippet` (все вместе либо все отсутствуют). Поля `side` у контекста нет: UI показывает «Существующий код» одной колонкой, без сравнения версий и подсветки добавлений. Пути, диапазоны, снимки и текст имеют те же проверки и лимиты, что у ссылок реализации. Контекст не заменяет ссылки, подтверждающие изменения.

Например, при замене локальной функции общей утилитой поместите изменённый вызов и удаление локальной функции в `implementation.references`, а неизменённую общую утилиту — в `context.references`. Описывайте в `implementation.summary` переход на общую утилиту, а не её создание. Пример структуры — `examples/report.json`.

Классифицируйте каждый фрагмент по исходному baseline и области всей задачи, включая её предыдущие итерации. Неизменённый символ внутри изменённого файла также относится к context. Изменения из предыдущих ревизий, которые всё ещё являются частью задачи, остаются в implementation; не подменяйте baseline последней ревизией. Если требование уже выполнялось и правки не нужны, укажите это в summary, оставьте implementation.references пустым при отсутствии изменений и приведите существующую реализацию в context. Не создавайте фиктивные before/after пары и не скрывайте реальные изменения в context. При неясной атрибуции раскройте ограничение вместо неподтверждённого утверждения о новой реализации. Агент проверяет классификацию по Git и исходной области задачи: валидация схемы и точности снимков сама по себе не доказывает, что код изменился.

## Human Approval Gate и интерфейс

Мутации feedback используют прежние expectedReportRevision/expectedFeedbackVersion. POST comments:

```json
{"expectedReportRevision":1,"expectedFeedbackVersion":0,"requirementId":"R-001","text":"Исправьте обработку отмены."}
```

PUT reviews/R-001:

```json
{"expectedReportRevision":1,"expectedFeedbackVersion":1,"status":"changes_requested"}
```

Комментарии и оценки не создают задания. POST review-submit:

```json
{"decision":"request_changes","expectedReportRevision":1,"expectedFeedbackVersion":2,"submissionId":"11111111-1111-4111-8111-111111111111"}
```

Ответ `{submissionId,workflow,replayed:false}`. Тот же UUID с теми же decision/revision/version возвращает replayed=true, даже после окончания итерации; с иным содержимым — SUBMISSION_CONFLICT/409. Второе новое решение в queued/completed не принимается. Проверки состояния/версий и запись сериализованы.

approve требует accepted каждого актуального требования именно текущей revision, отсутствия всех open comments (включая удалённые требования) и активного запуска. request_changes требует хотя бы одного открытого содержательного комментария; каждому актуальному changes_requested текущей revision нужен open comment к этому требованию. REVIEW_NOT_READY содержит details.reasons.

gate содержит approve и request_changes, каждый `{allowed:boolean,reasons:string[]}`. UI показывает причины, блокирует завершение при несохранённых черновиках, сохраняет прежний polling/конфликты. Новые комментарии после отправки явно относятся к следующему ревью и не изменяют snapshot. approve также сохраняет snapshot. completed относится к этому зафиксированному решению; последующие изменения live feedback не переписывают историю принятия. Принятие не вызывает commit/push/merge/deploy.

Submission: `{schemaVersion:1,sessionId,submissionId,reportRevision,feedbackVersion,decision,submittedAt,report,feedback}`. Максимум 11 MiB; Report/Feedback по 5 MiB, мутация 64 KiB. Snapshot никогда не перезаписывается. Архив всех старых Report не создаётся: контекст уже удалённого до отправки требования ограничен сохранёнными title/комментарием, если старый Report не был ранее отправлен в snapshot.

POST workflow-actions:

```json
{"action":"disable","expectedWorkflowVersion":6}
```

disable выключает автоматику, отменяет queued либо запрашивает прерывание running. cancel отменяет queued или выставляет cancelRequested активному запуску. retry разрешён для failed/blocked/cancelled, если процесс завершён, нет EXECUTION_UNCERTAIN и report ещё на отправленной revision. Он использует прежний snapshot/номер итерации, но новый iterationId/runId. Перед повтором проверьте рабочее дерево; rollback отсутствует. Включение и увеличение лимита — только локальный register.

## Workflow и переходы

Поля: schemaVersion=1, sessionId, монотонная version, state, reportRevision, iteration (0 до замечаний), iterationId (UUID попытки/null), submissionId (последнее решение/null), registration `{id,autoContinue,maxIterations}`, lastRun, publication, cancelRequested, problem, createdAt, updatedAt.

registration.id — безопасный alias. lastRun: `{runId,outcome,startedAt,finishedAt,code}`, outcome = running/succeeded/failed/blocked/cancelled. publication = `{submissionId,runId,revision}`/null: связь с попыткой вне Report v1. problem = `{code,message}`/null; сообщения фиксированы, сырые исключения не выдаются браузеру.

| Из | Допустимые состояния |
|---|---|
| implementing | verifying, awaiting_review, blocked, failed, cancelled |
| verifying | verifying, awaiting_review, blocked, failed, cancelled |
| awaiting_review | completed, queued, awaiting_review |
| queued | reworking, awaiting_review, blocked, cancelled |
| reworking | verifying, blocked, failed, cancelled |
| completed | awaiting_review |
| blocked | queued, failed, awaiting_review, cancelled |
| failed | queued, awaiting_review, cancelled |
| cancelled | queued, awaiting_review |

Каждое именованное действие дополнительно проверяет свои условия. implementing оставлен для будущих ранних фаз; текущий API начинает с первого Report. verifying→verifying поддерживает публикацию после начала проверки. Явная новая ручная публикация после completed вновь открывает review.

## Контроллер и восстановление

Bridge использует тот же Storage локально; HTTP claim/finish/register отсутствуют. Под session lock claim проверяет queued, alias, разрешение и лимит, создаёт уникальный runId и reworking до запуска процесса. Повторный claim возвращает null. Глобальный controller.lock и последовательный worker исключают параллельные управляемые запуски thread/деревьев. До prompt записывается приватный `controlDir/runs/<runId>.json` с PID; PID reuse не доказывает идентичность процесса.

После выхода проверяются sessionId, submission/run, revision ровно snapshot.revision+1 и отсутствие конфликтующей второй публикации. Только успешный процесс с корректным отчётом возвращает awaiting_review. Иначе START_FAILED/EXECUTOR_FAILED/REPORT_NOT_PUBLISHED либо EXECUTION_UNCERTAIN/blocked.

Multi-file commit: сначала атомарно пишется transaction.json с будущими документами (redo journal), затем immutable submission/report и workflow, затем journal удаляется. Файлы fsync перед rename, каталоги fsync на POSIX при поддержке FS; на Windows fsync каталога недоступен. Все чтения/записи сначала завершают journal. Повреждённый journal/конфликт immutable snapshot сохраняется и даёт RECOVERY_REQUIRED/500. Crash после фиксации journal не теряет отправленное ревью. Аппаратный отказ/потеря питания зависят от FS; exactly-once внешнего процесса не обещается.

Server имеет server.lock на data dir. Короткие файловые locks с PID/host/nonce дополняют Promise-очередь. Заведомо умерший локальный PID освобождает lock; живой/чужой/повреждённый/неполный lock не крадётся. При редком падении очистки может остаться `.reaper`; остановите компоненты и проверьте состояние перед удалением. Не удаляйте locks работающих процессов.

Перезапуск Server восстанавливает journal без запуска агента. Перезапуск Bridge переводит оставшиеся running в blocked, включая удалённые из config сессии. Пока есть неопределённое выполнение, весь worker остановлен: неизвестный процесс может менять общее дерево. Даже найденная публикация после неизвестного исхода требует локальной сверки исполнителя.

Остановите Bridge, прочитайте status/run metadata, проверьте процессы/потомков и дерево, остановите остаточные процессы. Затем:

```sh
node bridge/cli.mjs status --config /absolute/path/bridge.private.json --session my-task
node bridge/cli.mjs reconcile --config /absolute/path/bridge.private.json --session my-task --version 9 --executor-stopped
```

reconcile допустим для blocked/failed/cancelled с lastRun и точной version. Корректная найденная публикация возвращает awaiting_review, иначе failed/INTERRUPTED; далее UI retry или `node bridge/cli.mjs retry --config /absolute/path/bridge.private.json --session my-task --version 10`. Если recovery изменил version, снова прочитайте status. executor-stopped — заявление человека, не автоматическая проверка ОС.

CLI-адаптер запрашивает SIGINT при cancel/таймауте. Переносимой гарантии graceful interrupt всего дерева процессов нет, поэтому такой исход всегда blocked/EXECUTION_UNCERTAIN. FakeExecutor может подтверждать CANCELLED. Исходники не откатываются. maxIterations ограничивает автоматические human-итерации; превышение — ITERATION_LIMIT. Ручной retry номер не увеличивает; после проверки точный локальный once может превысить автоматический лимит.

## Codex: выбор и проверка

Команда адаптера: `codex exec --json --sandbox <profile> -C <workspace> -c 'approval_policy="on-request"' resume <exact-thread-UUID> -` (профиль может выбирать untrusted). Prompt — stdin. Официальные документы описывают точный resume ID и наследование сохранённых roots/permissions; здесь cwd/sandbox задаются профилем, дополнительные roots не добавляются. Перед регистрацией проверьте сохранённые права/roots thread. [OpenAI non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode), [CLI reference](https://learn.chatgpt.com/docs/developer-commands?surface=cli).

SDK рассмотрен как программная альтернатива, но зависимость для одного ограниченного subprocess не нужна. App Server нужен при собственном управлении approvals/живыми событиями; этот scope не требует клиента. [OpenAI: выбор интеграции](https://developers.openai.com/blog/codex-as-a-platform).

Проверены installed CLI 0.165.0-alpha.1.2, exec/resume help и login status: **Not logged in**. codex-resume-probe остановился на preflight без LLM. Реальный resume, публикация агентом, sandbox-поведение этой версии и обновление открытого Codex окна **не проверены**. Вход в desktop не доказывает вход в CLI. Транспорт проверен нативным test subprocess, workflow — FakeExecutor.

После локального входа:

```sh
node scripts/codex-resume-probe.mjs /absolute/path/to/codex
```

```powershell
node scripts/codex-resume-probe.mjs (Get-Command codex).Source
```

Probe создаёт одноразовый Git repo под .test-artifacts, два read-only модельных turn, сохраняет новый thread и проверяет память при точном resume. Пользовательские thread не продолжаются. Затем отдельно проверьте полный skill→API→следующая revision→approve, отмену/ограничения записей и наблюдение этого thread в desktop. Успех marker probe не доказывает готовность полного workflow.

## Переменные и необходимая агентская работа

| Переменные | Назначение |
|---|---|
| AGENT_REVIEW_HOST/PORT/DATA_DIR/TOKEN | Прежние настройки Server; Bridge использует тот же DATA_DIR/PORT/TOKEN |
| REVIEWMASTER_URL | Origin клиента; default http://127.0.0.1:8765, у Bridge из config |
| REVIEWMASTER_SESSION_ID | Проверка сессии публикации агента |
| REVIEWMASTER_SUBMISSION_ID/RUN_ID | Заголовки публикации/status |
| REVIEWMASTER_SNAPSHOT_PATH | Только immutable snapshot |

AGENTS.md, implementation-review skill и hooks здесь не изменялись. Агентская часть должна принять последовательность выше, сохранять IDs, читать snapshot, передавать run headers, обрабатывать 409 и завершать turn после публикации. Методология code review остаётся в skill. Общий Bearer не разделяет права человека и агента технически: это доверенная локальная интеграция, а не многопользовательские роли.
