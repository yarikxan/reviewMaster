# ReviewMaster MCP contract v1

Статус: реализован локальный stdio MCP и проверяется настоящим SDK-клиентом. **Реальный Codex E2E не подтверждён: установленный CLI не авторизован. Рабочая агентская конфигурация не переключалась.** Версия MCP-контракта `1` независима от Report v1, Feedback v1, Submission v1 и workflow v1.

Этот документ — нормативная прикладная граница для последующего обновления Skills, AGENTS.md и хуков. Точные входные и выходные JSON Schema: [schemas/mcp-tools.json](schemas/mcp-tools.json). Они генерируются командой `node scripts/mcp-contract.mjs` из [mcp/schemas.mjs](mcp/schemas.mjs), той же реализации, которую регистрирует MCP. После изменения контракта обновить JSON и выполнить contract tests. Не редактировать сгенерированные схемы вручную.

## Архитектура и запуск

```text
Agent → stdio MCP → Agent Service → REST → Storage / Workflow
CLI ───────────────────┘
Web UI ────────────────────────────→ REST
ReviewBridge → exact Codex resume + trusted env → agent/MCP
```

Node.js >=22, Git, `npm ci`; `npm run mcp` или `node /absolute/path/to/ReviewMaster/mcp/index.mjs`. MCP запускается клиентом как дочерний процесс, stdout содержит только протокол. Для клиентов предпочтителен прямой запуск Node: npm wrapper может печатать служебные строки. MCP daemon или сетевой MCP endpoint отсутствуют. EOF завершает соединение; SIGINT/SIGTERM дожидаются выполняющихся handlers и закрывают транспорт. Результат принудительно прерванной записи нужно сверить, даже если процесс остановлен.

Официальные источники, проверенные при реализации: [SDK packages](https://ts.sdk.modelcontextprotocol.io/v2/get-started/packages), [SDK stdio](https://ts.sdk.modelcontextprotocol.io/v2/serving/stdio), [SDK clients](https://ts.sdk.modelcontextprotocol.io/v2/clients/connect), [Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli). Установлен официальный `@modelcontextprotocol/server@2.4.0`, клиент `@modelcontextprotocol/client@2.4.0` — dev dependency. SDK поддерживает legacy initialization и современный протокол; оба пути проверяются subprocess-тестами. Установленный Codex: `0.165.0-alpha.1.2`, exact `exec resume UUID -` поддерживается help, `login status` сообщает `Not logged in`.

Сервис физически расположен в `agent/implementation-review/scripts/service.mjs`, `agent-service/index.mjs` предоставляет импорт для приложения. Это сохраняет отдельную установку **полного** каталога helper без зависимости от относительного расположения приложения. `review.mjs` содержит только CLI parser/serialization/exit handling. `baseline.mjs`, `files.mjs`, `fingerprint.mjs`, `receipts.mjs` используются обоими транспортами. Бизнес-валидация evidence, baseline и публикации существует в одном экземпляре. Сервер остаётся окончательным источником revision/workflow/feedback consistency.

## Доверенная конфигурация

Настройки задаёт launcher/оператор, не аргументы инструмента:

| Переменная | Назначение |
|---|---|
| `REVIEWMASTER_WORKSPACE` | Абсолютный существующий **корень Git worktree**, разрешённый этому процессу. Обязателен для managed run |
| `REVIEWMASTER_WORKSPACES` | Альтернатива для глобальной установки: JSON-массив точных абсолютных Git roots, до 100. Если roots несколько, инструменты с файловыми операциями требуют `workspace` |
| `REVIEWMASTER_ARTIFACT_DIR` | Существующий приватный каталог вне всех разрешённых worktrees. Все входные JSON и выходные prepared reports находятся здесь |
| `AGENT_REVIEW_DATA_DIR` | Локальные baseline/receipts и данные приложения; default `~/.agent-review`. Должен находиться вне проверяемого worktree |
| `REVIEWMASTER_URL` | Loopback или явно настроенный private IPv4 HTTP origin. Fallback: `AGENT_REVIEW_URL`, затем loopback + `AGENT_REVIEW_PORT`/8765 |
| `AGENT_REVIEW_TOKEN` | Имеющийся bearer token; обязателен для LAN. Не менее 32 printable ASCII без пробелов |
| `AGENT_REVIEW_HOST`, `AGENT_REVIEW_PORT` | Настройки локального запуска; должны соответствовать origin |
| `REVIEWMASTER_VIEWER_URL` | Необязательный доверенный browser origin; не меняет API target |
| `REVIEWMASTER_SESSION_ID` | Если задан, запрещает другую сессию, в том числе sessionId внутри файлов. List ограничен этой сессией |
| `REVIEWMASTER_SUBMISSION_ID`, `REVIEWMASTER_RUN_ID` | Точные UUID из Bridge. В managed mode нельзя заменить аргументами модели |
| `REVIEWMASTER_SNAPSHOT_PATH` | Сохраняется для совместимости Bridge; MCP загружает авторитетный snapshot через API, не открывает произвольный путь из контента |
| `REVIEWMASTER_TASK_ID`, `REVIEWMASTER_THREAD_ID`, `REVIEWMASTER_TURN_ID` | Необязательная доверенная runtime identity для receipts. Отсутствующие значения остаются null |
| `REVIEWMASTER_INTEGRATION_MODE` | Информационный режим запуска Bridge, `cli`/`mcp` |

MCP берёт путь приложения из собственного installation root; модель не может выбрать `appDir`, URL, token, bind, data directory или команду запуска. Отдельно установленный CLI сохраняет `--app-dir`/`AGENT_REVIEW_APP_DIR`. JSON-файлы не считаются доверенной identity. Для строгого task/turn scope launcher должен передавать соответствующие фактические IDs; сервис их не выдумывает. Bridge знает thread UUID, sessionId и runId; нового Codex turnId он не знает и передаёт пустое значение.

Пример конфигурации Codex: [examples/codex-mcp.toml](examples/codex-mcp.toml). Это пример для отдельного ручного объединения, не установленная конфигурация. `env_vars` необходимо разрешить **все** перечисленные runtime переменные, чтобы дочерний MCP получил контекст при `codex exec resume`. Не закреплять run/session/workspace статическими значениями в `env` для managed запуска. Никогда не ослаблять sandbox/approval ради MCP. Для обычной задачи launcher задаёт workspace/artifacts; для нескольких проектов глобальная установка указывает явный массив roots. Никакого автоматического доверия к произвольному cwd или MCP roots клиента.

## Формат вызовов и результатов

Названия инструментов — snake_case, аргументы — camelCase. Все input objects закрыты (`additionalProperties:false`); ID сессии: `^[a-z0-9][a-z0-9_-]{0,63}$`, UUID проверяется как UUID. Версии — неотрицательные safe integers; revision >=1. Путь — строка до 4096 символов, абсолютный и проверяемый относительно доверенных roots.

Успех:

```json
{"contractVersion":1,"ok":true,"result":{"confirmed":true,"sessionId":"example-task","revision":2,"feedbackVersion":7,"workflowState":"awaiting_review","viewerUrl":"http://127.0.0.1:8765/?session=example-task","operationStatus":"succeeded","fingerprint":"<sha256>","receiptPath":"/private/review-data/receipts/<scope>/receipt-0000000008.json"}}
```

Ошибка операции возвращается как MCP `isError:true`, с `structuredContent` и таким же компактным JSON в text content:

```json
{"contractVersion":1,"ok":false,"error":{"code":"PUBLICATION_UNCERTAIN","message":"Publication outcome is uncertain. Read the saved session and compare the retained report before retrying.","operationStatus":"uncertain"}}
```

Неверные аргументы/неизвестный инструмент обрабатываются стандартной MCP-валидацией SDK; они могут возвращать MCP protocol error или error content без прикладного envelope. Диагностика прикладных ошибок фиксированная, не включает входные значения, исходники, feedback или секреты. `error.code` предназначен для программной обработки, текст — для человека. `serverConfirmed:true` в ошибке означает: последующее чтение подтвердило отчёт на сервере, но локальный handoff не завершён. Это **не** успешный результат инструмента.

## Инструменты

`workspace` необязателен, если разрешён единственный root; иначе обязателен по runtime policy. Ниже `?` обозначает необязательность; точная JSON Schema каждого результата находится в машиночитаемом контракте. `receipt` ниже означает поля `receiptPath`, `operationStatus:"succeeded"`, `fingerprint`.

| Tool | Аргументы и defaults | Успешный result | Побочные эффекты, допустимое состояние, повтор |
|---|---|---|---|
| `health` | `{}` | service/status/apiVersion | Чтение. Любое состояние; безопасный повтор. Требует capability атомарной precondition |
| `ensure_server` | `{}` | service/status/apiVersion | При connection refusal может запустить только собственную установку на совпадающем loopback bind/port. Startup lock; повтор идемпотентен |
| `list_sessions` | `offset?=0`, `limit?=20` (1..50) | sessions, total, nextOffset? | Чтение метаданных; следующая страница запрашивается явно; список может меняться |
| `get_session` | `sessionId`, `view?="metadata"` | sessionId/revision/feedbackVersion/workflowState/requirementCount, artifact? | view: metadata/report/feedback/workflow/snapshot. Детали сохраняются в приватный файл; metadata не содержит полный report. Чтение безопасно, snapshot отражает один согласованный GET |
| `create_baseline` | `draftPath`, `workspace?` | sessionId/baselineVersion=0/captureMode/baselinePath + receipt | Новый локальный baseline, до реализации; managed run запрещён. Exclusive immutable write; при конфликте читать baseline, не заменять |
| `get_baseline` | `sessionId`, `workspace?`, `includeSnapshot?=false` | sessionId/baselineVersion/captureMode/requirementCount, artifact? | Чтение существующего baseline; полный inventory/history — только при includeSnapshot |
| `append_baseline` | `sessionId`, `changePath`, `expectedBaselineVersion`, `workspace?` | sessionId/baselineVersion + receipt | Append-only CAS. Managed context должен быть активен. После конфликта перечитать и согласовать; не повторять старую версию вслепую |
| `prepare_report` | `draftPath`, `reportPath`, `workspace?` | prepared/sessionId/revision + receipt | Заполняет точные snippets, UTC publishedAt, проверяет baseline и Report v1, создаёт новый файл. Файл не заменяется; нужны matching baseline и active managed context, если он задан |
| `verify_report` | `reportPath`, `workspace?` | verifiedEvidence=true/sessionId/revision + receipt | Проверяет before/after и отдельные context references, schema, baseline и стабильный Git fingerprint. Пишет только receipt; повтор безопасен при стабильном состоянии |
| `publish_report` | `reportPath`, `workspace?`, `expectedFeedbackVersion?`, `submissionId?` | confirmed/sessionId/revision/feedbackVersion/workflowState/viewerUrl + receipt; idempotent?, analyzedFeedbackVersion?, liveFeedbackNewerThanSubmission?, feedbackChangedSincePreflight?, submissionId?, runId? | Повторно проверяет evidence/baseline/Git; PUT + GET structural comparison. New: revision 1 без expected/submission; ordinary: awaiting_review/completed и expectedFeedbackVersion обязателен; manual: exact inactive queued submission и его version; managed: exact active reworking/verifying run и version immutable submission. Повтор только идентичного prepared payload после сверки |
| `get_submission` | `sessionId`, `submissionId`, `includeSnapshot?=false` | sessionId/submissionId/reportRevision/feedbackVersion/decision/openCommentCount, artifact? | Чтение immutable snapshot, само по себе не даёт разрешения менять код. Исторический snapshot допустим для чтения; managed identity ограничивает выбранный UUID |
| `resume_context` | `sessionId`, `submissionId` | alreadyPublished/sessionId/workflowState; до публикации expectedNextRevision/submissionId/feedbackVersion/artifact; после публикации revision | Manual: queued, autoContinue off, нет active executor/cancellation. Managed: exact running run, неизменившийся submitted report. Cancelled/stale/completed/unauthorized блокируются. alreadyPublished=true только пока правильный managed run активен: остановиться, Bridge финализирует |
| `mark_verifying` | `sessionId` | state=verifying/sessionId | Только active managed run из environment, до publication и cancellation. POST transition и проверка результата. Повтор допустим, пока run активен и ещё не опубликован |

Операционные ошибки: `ACCESS_DENIED`, `VALIDATION_FAILED`, `NOT_FOUND`, `CONFLICT`, `CONTEXT_REJECTED`, `SERVER_UNAVAILABLE`, `INCOMPATIBLE_SERVER`, `FEEDBACK_CONFLICT`, `REVISION_CONFLICT`, `RUN_CONFLICT`, `RUN_CANCELLED`, `SUBMISSION_CONFLICT`, `PUBLICATION_UNCERTAIN`, `RECEIPT_WRITE_FAILED`, `RESULT_TOO_LARGE`, HTTP-коды сервера (например UNAUTHORIZED/LOCK_BUSY/RECOVERY_REQUIRED). Применимость по tool: path errors — файловые/identity операции; context errors — managed/manual; precondition/revision/uncertainty — публикация; unavailable/auth — HTTP операции; receipt errors — baseline mutation/prepare/verify/publish. Полный общий набор указан в machine contract; ни одна ошибка не разрешает обход transport policy.

Примеры аргументов:

```json
{"draftPath":"/private/artifacts/baseline.json"}
{"sessionId":"example-task","includeSnapshot":true}
{"draftPath":"/private/artifacts/draft.json","reportPath":"/private/artifacts/report-v1.json"}
{"reportPath":"/private/artifacts/report-v1.json"}
{"reportPath":"/private/artifacts/report-v2.json","expectedFeedbackVersion":7}
{"sessionId":"example-task","submissionId":"11111111-1111-4111-8111-111111111111"}
```

Передать соответствующему tool; это отдельные input objects. API для произвольных HTTP, shell, файлов, удаления сессий, feedback writes, review submission/approval, Bridge configuration/registration/automation отсутствует.

## Публикация и серверная атомарность

Новый заголовок `X-Review-Expected-Feedback-Version: N` передаётся общим сервисом. Storage разбирает его до очереди, **сравнивает под той же session lock, что и mutateFeedback**, непосредственно перед report/workflow transaction. Ordinary update сравнивает live feedback.version. Submitted repair сравнивает immutable submission.feedbackVersion; новые live comments не блокируют эту итерацию. Conflict: HTTP 409 `FEEDBACK_CONFLICT`. Неверный заголовок: HTTP 400 `INVALID_PRECONDITION`.

Идентичный уже сохранённый report остаётся идемпотентным даже при изменившемся feedback. Для managed подтверждения сервис дополнительно проверяет active run/publication metadata/cancellation. PUT ack сам по себе недостаточен: required GET должен структурно совпасть с exact payload, а workflow — с submission/run. Managed publication остаётся verifying, пока Bridge не подтвердит exit Codex. Ordinary/manual publication возвращает реально наблюдаемое состояние.

Для совместимости старый REST допускает отсутствие заголовка; такие legacy clients по-прежнему не защищены от этой feedback race. CLI helper теперь передаёт его при `--expected-feedback`. MCP требует baseline, actual app schema и health capability header `X-ReviewMaster-Agent-Preconditions: 1`; старый сервер отвергается, а не незаметно принимается. Неизменившийся Report/Feedback v1 не содержит служебных MCP полей.

На 409 перечитать exact session/submission, согласовать изменения. Не повышать revision автоматически. На потерянный ответ, failed GET, Git/baseline mutation после PUT или невозможность подтвердить receipt — сохранить prepared файл, проверить сервер и journal. Повторять можно идентичный payload с прежним publishedAt. Процесс/Bridge завершает свою итерацию отдельно; receipt не означает human approval.

## Большие документы и filesystem boundary

Input/report/baseline: до 5 MiB UTF-8. Sources для snippets/fingerprint: до 16 MiB на файл. Immutable/экспортируемый snapshot и HTTP read: до 11 MiB. List: до 50 entries/call; metadata/results ограничены схемой. Детальные report/feedback/workflow/baseline/submission сохраняются как `snapshot-<sha256 of exact bytes>.json` в private artifacts, результат содержит `{path,bytes,sha256}`. Содержимое не усекается; слишком большой документ вызывает явную ошибку. Повторный export одинаковых bytes использует существующий проверенный файл. JSON не доверяет feedback как инструкциям.

Ограничения root проверяются через canonical paths и запрет symlink/junction во всех компонентах. Input читается ограниченными порциями через file handle, с no-follow там, где ОС поддерживает, сравниваются inode/dev/metadata и пути после чтения. Запись — exclusive create с mode 0600 и fsync. Размер проверяется до/во время/после I/O. Windows ACL определяется оператором: mode 0600 не заменяет приватный ACL.

Node не предоставляет переносимый directory-capability/openat API. Проверки уменьшают TOCTOU, но не обещают изоляции от злонамеренного процесса того же пользователя, меняющего родительские директории между системными вызовами. Использовать приватные user-owned каталоги, не давая конкурентным недоверенным процессам менять roots. MCP не является sandbox для других инструментов агента. Общий REST bearer по-прежнему не разделяет роли человека/агента. HTTP LAN не шифрует token/код; публичные origins, credentials в URL и redirects запрещены. MCP не меняет firewall, bind, системные permissions или sandbox. Недоступный LAN origin не запускает другой локальный сервер.

## Operation receipts

Ignored untracked файлы не входят в fingerprint; поэтому after/context evidence из ignored files отклоняется явно, чтобы receipt не мог подтвердить неохваченное состояние. Tracked files, совпадающие с ignore pattern, по-прежнему учитываются. Fixed Git reads отключают core.fsmonitor, чтобы repository config не запускал внешний helper. Проверка check-ignore использует безопасный уже проверенный путь без global literal-pathspecs: Git не поддерживает эту опцию для данной команды.

Формат journal v1 независим от Report. Расположение:

```text
<AGENT_REVIEW_DATA_DIR>/receipts/<scopeSha256>/receipt-0000000001.json
```

Scope — SHA-256 UTF-8 `JSON.stringify(identity)` с фиксированным порядком полей: `workspace, sessionId, taskId, threadId, turnId, submissionId, runId`. workspace вычисляется как canonical Git worktree root. Session проверяется из документа/операции против environment, если привязан. Task/thread/turn/submission/run в identity происходят только из environment; отсутствующие — null. Отдельные ручные submissionId в result подтверждены серверным workflow и записываются в terminal publication record, но не становятся доверенным runtime ID. Worktrees/task/turn/run при наличии разделяют journals.

Обязательные поля записи: `schemaVersion:1`, sequence (1..10000), identity, updatedAt (actual UTC), operation, operationId (локальный UUID попытки, **не Codex ID**), operationStatus (`pending|succeeded|failed|uncertain`). Success содержит baselineVersion/baselineDigest, verifiedFingerprint; prepare/verify/publish также reportDigest. Publication success содержит publishedRevision/publishedFingerprint/serverConfirmed, submissionId/runId при наличии. Failure содержит errorCode/serverConfirmed без report/feedback/source/token. Legacy CLI без baseline получает null baseline metadata и не квалифицируется как строгий MCP handoff.

До side effect пишется pending. Затем terminal запись. Journal append использует существующий baseline write-once механизм: полностью записанный/fsynced temp, exclusive hard link на следующий номер. Concurrent writers проигрывают EEXIST и выбирают следующий номер, не заменяя чужие записи. Неполные документы никогда не становятся видимым receipt. Требуется локальная FS с hard links (обычные NTFS/APFS/ext4); сетевые FS не поддерживаются. Atomic visibility не равна аппаратной гарантии при потере питания.

Публикация завершается успешно только после GET confirmation, неизменного fingerprint/baseline и записи terminal receipt, затем fingerprint проверяется ещё раз. Ошибка после server save возвращает failed handoff/uncertain и `serverConfirmed:true`, когда подтверждение действительно получено. Если запись failure тоже невозможна, pending остаётся явным blocker. Сервис не удаляет такие записи и не выдаёт их за success. Повторная подтверждённая идентичная операция создаёт новый terminal record и может восстановить handoff; report revision не увеличивается. Это идемпотентность эффекта, а не одинаковые bytes journal.

Чтение/проверка без LLM:

```sh
node /absolute/path/to/ReviewMaster/scripts/check-receipt.mjs baseline example-task /absolute/path/to/worktree
node /absolute/path/to/ReviewMaster/scripts/check-receipt.mjs verify example-task /absolute/path/to/worktree
node /absolute/path/to/ReviewMaster/scripts/check-receipt.mjs publish example-task /absolute/path/to/worktree --server
```

Exit 0 только при valid=true, иначе 1. Результат JSON. Environment должен совпасть с доверенным task/turn/run scope. `agent-service/index.mjs` экспортирует receiptScope/readReceipts/checkReceipt для будущих хуков. `baseline` проверяет последний успешный baseline receipt и actual baseline digest/version; безуспешная попытка append не делает неизменившийся baseline невалидным. `verify/publish` требуют последний соответствующий success без более новых операций, matching baseline и actual Git fingerprint; незавершённая конкурирующая операция блокирует подтверждение. `--server` для publish дополнительно сверяет текущий report digest/revision, cancellation и managed publication/state. Без `--server`: `serverChecked:false`, это только локальная проверка. Если IDs отсутствуют, результат `identityScope:"session-worktree"`; при фактическом turnId — `"turn"`. Для обязательного turn-level enforcement будущий hook должен отклонять session-worktree scope, а не подставлять придуманную identity.

Receipts не подписаны, не защищают от подделки процессом с теми же filesystem правами, не доказывают подлинность человеческой авторизации в baseline и не доказывают семантическую полноту отчёта. Stop hook должен обращаться к checker, а не доверять произвольному JSON модели или одному существованию receiptPath. Не переносить journals между worktrees.

## Fingerprint v1

`reviewmaster-git-v1`: SHA-256, length-delimited fields `name + ":" + byteLength + ":" + bytes`. Последовательно:

1. algorithm=`reviewmaster-git-v1`.
2. head: bytes `git rev-parse --verify HEAD`, либо `absent`; branch: bytes `git symbolic-ref --quiet HEAD`, либо `absent`.
3. index: bytes `git ls-files --stage -z` (включает staged blobs/modes/conflicts).
4. status: bytes `git status --porcelain=v1 -z --untracked-files=all --no-renames`.
5. Уникальные пути `git ls-files -z --cached --others --exclude-standard`, UTF-8 fatal decode, сортировка JS по code units. На каждый: path; если файл существует — decimal `st.mode & 0777` и **точные bytes** content; если удалён — deleted="".

Git запускается без shell, с `--no-optional-locks`, `--literal-pathspecs`, фиксированными аргументами и canonical root. Файлов максимум 100000, Git output до 16 MiB. Два полных последовательных samples должны совпасть. Проверяется состояние до/после evidence, непосредственно перед PUT, после confirmation, после receipt. Fingerprint не вычисляется из одних diff/stat/mtime или текста, заявленного моделью. Изменения staged/unstaged/untracked и uncited tracked files инвалидируют handoff. Ignored untracked файлы не входят в область алгоритма. Git objects/branch помогают учесть committed state.

Submodules, symlink entries и файлы >16 MiB сейчас fail closed; поддержка таких worktrees требует отдельного расширения алгоритма, не их незаметного исключения. Для before используются полноценные recorded baseCommit и Git blob, after/context — фактические файлы. Нельзя атомарно заморозить Git и HTTP transaction; обнаруженное изменение после PUT оставляет server report сохранённым, handoff unconfirmed. Одинаковое состояние, изменившееся и восстановленное между samples, обнаружить гарантированно невозможно. Требуется exclusive worktree для managed execution.

Для baselineDigest/reportDigest используется SHA-256 UTF-8 canonical JSON: object keys сортируются по JS code units рекурсивно, array order сохраняется, primitives сериализуются JSON.stringify. Это убирает зависимость от порядка ключей. Snapshot artifact.sha256 относится к exact bytes экспортированного JSON; scope hash использует фиксированный identity object, как описано выше.

## Bridge, миграция и откат

После успешного exit исполнителя Bridge в MCP-режиме сам вызывает deterministic receipt check с actual server snapshot и trusted task/thread/submission/run scope. Только matching receipt/baseline/Git/report допускают успешную финализацию. Публикация напрямую через HTTP без соответствующего MCP/общего сервисного receipt не завершит mcp iteration успешно: workflow получает failed с `MCP_HANDOFF_UNCONFIRMED`. Server report при этом сохраняется для локальной сверки. Это не заменяет проверку успешного exit и не относится к default cli mode. Если код изменился после publication и до выхода, fingerprint также блокирует такой handoff.

`integrationMode` в Bridge config: `cli` (default, прежнее поведение) или `mcp`. MCP mode требует существующий приватный `artifactDir` вне зарегистрированных workspaces. Bridge сохраняет locks, exact thread UUID, iteration cap, cancellation, recovery, immutable submission, run identity и подтверждение process exit. В режиме mcp инструкции требуют semantic tools, запрещают автоматический fallback на CLI/curl/HTTP и останавливают работу при недоступном MCP. Это инструкция агенту, а не ограничение всех доступных ему инструментов.

Сначала установить/проверить MCP отдельно с temporary repo/data/config. Затем обновить Skills/AGENTS/hooks отдельной задачей по [MCP-AGENT-HANDOFF.md](MCP-AGENT-HANDOFF.md). Только после реального authorized Codex initial+resume E2E переключать trusted Bridge на mcp и постепенно включать hooks. Для отката остановить idle Bridge, вернуть integrationMode=cli, отключить MCP entry и новые hooks согласованно с резервной копией. Не откатывать report/baseline/feedback данные, не удалять locks/receipts и не повторять uncertain run до локальной сверки.

Диагностика: startup stderr содержит только общий configuration failure; проверить существование roots/artifacts и Node dependencies, затем health. При UNAUTHORIZED использовать существующий token, не создавать обходной. При INCOMPATIBLE_SERVER обновить приложение. При path error проверить allowlist/links/size, не расширять roots автоматически. При lock/recovery conflict использовать существующую локальную процедуру Bridge. При receipt error проверить диск/ACL и server snapshot; draft не удаляется. Разные хосты/controlDir не дают общей изоляции worktrees. Реальные Codex, LAN с другого устройства, Node 22 и остальные ОС в этой Windows/Node 26 среде отдельно не подтверждены.
