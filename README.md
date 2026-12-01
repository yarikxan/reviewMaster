# ReviewMaster

Локальный viewer отчётов «требование → реализация → фактический код» с сохраняемыми замечаниями человека. Реализует MVP из `implementation-review-mvp.md`: Node HTTP, JSON-файлы, статический UI без сборки. Агент публикует отчёт через API; браузеры получают актуальное состояние с сервера каждые 3 секунды.

Добавлен итеративный Human-in-the-loop workflow: человек отдельно завершает ревью, замечания фиксируются неизменяемым snapshot, локальный Review Bridge может возобновить сохранённую сессию Codex. Автоматическое продолжение выключено по умолчанию. Ожидание ревью не использует модель. **Реальный Codex resume пока не проверен: установленный CLI не авторизован.** Контракты и fake executor протестированы.

- [Самодостаточный контракт агента, UI и контроллера](AGENT-INTEGRATION.md).
- [Фоновый запуск, launchd и восстановление](SERVICE-SETUP.md).
- [Фактические проверки и ограничения](IMPLEMENTATION-REPORT.md).
- [MCP-контракт, безопасность и receipts](MCP-CONTRACT.md).
- [Передача агенту настройки Skills/AGENTS/hooks](MCP-AGENT-HANDOFF.md).

## MCP для AI-агентов

Реализован локальный stdio MCP с 13 семантическими tools: health/ensure, чтение сессий, baseline, prepare/verify/publish и immutable submission/resume/verifying. MCP и переносимый CLI используют общий Agent Service; REST API и UI сохранены. Сервер атомарно проверяет ожидаемую версию feedback при публикации с новым заголовком. Publication подтверждается чтением сохранённого отчёта, а operation receipts связывают проверку с фактическим Git fingerprint.

После `npm ci`: `npm run mcp` или `node /absolute/path/to/ReviewMaster/mcp/index.mjs`. MCP запускается host-клиентом, отдельная служба не нужна. До запуска задайте доверенные `REVIEWMASTER_WORKSPACE`, существующий приватный `REVIEWMASTER_ARTIFACT_DIR` вне worktree, URL/token/data dir. Модель не может расширять эти каталоги аргументами tools. Для нескольких репозиториев есть явный allowlist. Детали больших snapshots возвращаются приватным файлом без усечения.

[Пример Codex TOML](examples/codex-mcp.toml) не устанавливается автоматически. ReviewBridge сохраняет `integrationMode: "cli"` по умолчанию; `"mcp"` требует private artifactDir и запрещает автоматический HTTP/CLI fallback в инструкциях resume. **Реальный Codex E2E пока не подтверждён: CLI не авторизован.** Следующий этап — отдельное подключение MCP, обновление агентских инструкций/хуков и изолированные real initial/resume tests по handoff. Пользовательская конфигурация не изменена.

## Установка и локальный запуск

Нужны Node.js **22 или новее** и npm. Проверьте `node --version`: если менеджер версий сообщает, что активная версия не настроена, сначала активируйте установленную Node.js. Сервер не настраивает менеджер версий за пользователя.

Из каталога проекта, одинаково для macOS/Linux и Windows PowerShell:

```sh
npm ci
npm test
npm start
```

Для отдельного идемпотентного фонового запуска: `node scripts/ensure-server.mjs` (либо `npm run ensure`). Он повторно использует совместимый сервер, проверяет ready и не завершает чужой процесс при занятом порте. При уже установленных зависимостях `node --test` запускает те же тесты без npm wrapper.

Открыть [http://127.0.0.1:8765](http://127.0.0.1:8765). Остановить сервер: Ctrl+C. При SIGINT/SIGTERM сервер прекращает принимать новые подключения и ждёт активные записи; при принудительном завершении процесса обработчик сигнала выполнить невозможно.

Первый запуск пустой. Демо публикуется только явным запросом; `examples/feedback.json` — пример контракта, он никогда не импортируется как пользовательская обратная связь.

## Публикация демо и чтение feedback

macOS/Linux, localhost без токена:

```bash
curl --fail-with-body -X PUT \
  http://127.0.0.1:8765/api/sessions/pdf-global-search/report \
  -H 'Content-Type: application/json' \
  --data-binary @examples/report.json

curl --fail-with-body \
  http://127.0.0.1:8765/api/sessions/pdf-global-search/feedback
```

Windows PowerShell, localhost без токена:

```powershell
Invoke-RestMethod -Method Put `
  -Uri 'http://127.0.0.1:8765/api/sessions/pdf-global-search/report' `
  -ContentType 'application/json; charset=utf-8' `
  -InFile './examples/report.json'

Invoke-RestMethod `
  -Uri 'http://127.0.0.1:8765/api/sessions/pdf-global-search/feedback' |
  ConvertTo-Json -Depth 30
```

Для curl в PowerShell используйте `curl.exe`, чтобы не попасть на одноимённый alias. После публикации: [демо-отчёт](http://127.0.0.1:8765/?session=pdf-global-search).

## Доступ с другого ПК в LAN

macOS/Linux:

```bash
export AGENT_REVIEW_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
export AGENT_REVIEW_HOST=0.0.0.0
npm start
```

Windows PowerShell:

```powershell
$env:AGENT_REVIEW_TOKEN = node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
$env:AGENT_REVIEW_HOST = '0.0.0.0'
npm start
```

Сохраните секрет в защищённом локальном окружении, если он должен переживать закрытие терминала. Во втором терминале задайте **тот же** токен. Его значение не выводится в startup log, не включается в URL и не записывается в JSON приложения.

Сервер покажет локальный URL и IPv4-адреса интерфейсов. На другом ПК откройте `http://<IP-ноутбука>:8765/?session=pdf-global-search`, введите токен в форме. Он остаётся только в памяти вкладки; после её перезагрузки вводится заново. `0.0.0.0` — адрес привязки, для браузера нужен IP интерфейса. Для конкретного LAN-IP вместо wildcard открывайте адрес этого интерфейса; показанный loopback URL может быть недоступен при bind только на конкретный IP.

Публикация и чтение с токеном (bash):

```bash
node scripts/agent-client.mjs publish ./examples/report.json
node scripts/agent-client.mjs feedback pdf-global-search
```

PowerShell:

```powershell
$headers = @{ Authorization = "Bearer $env:AGENT_REVIEW_TOKEN" }
Invoke-RestMethod -Method Put `
  -Uri 'http://127.0.0.1:8765/api/sessions/pdf-global-search/report' `
  -Headers $headers -ContentType 'application/json; charset=utf-8' `
  -InFile './examples/report.json'

Invoke-RestMethod `
  -Uri 'http://127.0.0.1:8765/api/sessions/pdf-global-search/feedback' `
  -Headers $headers | ConvertTo-Json -Depth 30
```

HTTP не шифрует код и токен. Используйте доверенную LAN; по возможности ограничьте входящий порт firewall основным ПК/доверенной подсетью. Не пробрасывайте порт через роутер в Интернет. Приложение не меняет firewall, роутер и системные политики. TLS, reverse proxy, аккаунты и удалённый облачный доступ в MVP не реализуются.

Если второй ПК не подключается, проверьте:

1. Ноутбук включён, сервер работает, bind установлен на `0.0.0.0` или нужный IP.
2. IP из startup log относится к общей сети, а не VPN/виртуальному адаптеру. Порт совпадает.
3. Firewall разрешает входящее соединение в доверенной сети. PowerShell на втором ПК: `Test-NetConnection <IP-ноутбука> -Port 8765`.
4. Wi-Fi не является гостевым и не включает client/AP isolation; устройства доступны друг другу.
5. При HTTP 401 используется тот же токен. При 403 открывайте IP/localhost, без DNS-алиасов и прокси: Host и Origin проверяются сервером.

## Конфигурация и данные

| Переменная | По умолчанию | Правило |
| --- | --- | --- |
| `AGENT_REVIEW_HOST` | `127.0.0.1` | IP без zone suffix; `localhost` нормализуется в `127.0.0.1` |
| `AGENT_REVIEW_PORT` | `8765` | Целое число 1–65535 |
| `AGENT_REVIEW_DATA_DIR` | `~/.agent-review` через `os.homedir()` | Относительный путь разрешается от текущего каталога |
| `AGENT_REVIEW_TOKEN` | Не задан | Для любого non-loopback bind обязателен, минимум 32 печатных ASCII-символа без пробелов; на loopback опционален |

Пример изменения каталога: bash `export AGENT_REVIEW_DATA_DIR="$HOME/review-data"`; PowerShell `$env:AGENT_REVIEW_DATA_DIR = "$env:USERPROFILE\review-data"`.

```text
~/.agent-review/sessions/session-<sessionId>/
  report.json
  feedback.json
  workflow.json
  submissions/<submission-uuid>.json
  transaction.json  # только незавершённая фиксация нескольких файлов
```

Рабочие данные находятся вне установки приложения. Один сервер обслуживает один data dir; server.lock исключает второй экземпляр. Promise-очередь дополнена файловыми locks для координации Server и Bridge. Один Bridge с общим пользовательским controlDir выполняет задания последовательно. Не меняйте JSON вручную во время работы. Агент читает отправленный snapshot, live feedback предназначен для текущего человеческого ревью.

Каждая запись: временный файл в том же каталоге → запись → fsync файла → закрытие → rename. Существующий файл не удаляется перед заменой. Первая публикация записывает feedback раньше report. После прерывания разрешается использовать только корректный пустой orphan feedback версии 0; остальные orphan/corrupt данные требуют ручной диагностики при остановленном сервере. Повреждённые данные и отсутствующий feedback опубликованной сессии возвращают 500, не заменяются пустыми. Список также сообщает об ошибке повреждённой сессии.

Submission/workflow и report/workflow фиксируются через redo journal и восстанавливаются после crash до чтения. Ошибки восстановления не сбрасывают данные. Файлы fsync перед rename; fsync каталога вызывается на POSIX при поддержке FS, но недоступен на Windows. Аппаратный отказ/потеря питания и полный архив ревизий не гарантируются. Для резервной копии остановите Server и Bridge, проверьте остановку исполнителя и скопируйте data dir и приватный controlDir. Не помещайте реальные отчёты, секреты и корпоративный код в Git или внешние сервисы.

## Контракт и ревизии

Публичная граница skill (полный контракт — AGENT-INTEGRATION.md):

- `schemas/report.schema.json` — Report v1, Draft 2020-12.
- `schemas/feedback.schema.json` — Feedback v1.
- `schemas/workflow.schema.json`, `schemas/submission.schema.json` — Workflow/Submission v1.
- `schemas/bridge-config.schema.json`, `examples/bridge.config.json` — доверенная локальная регистрация.
- `server/validation.mjs` и разделы 5–7 спецификации — семантика, межполевые проверки и HTTP.
- `examples/report.json`, `examples/feedback.json` — валидные примеры.

Схемы компилируются Ajv 8 в strict-режиме без coercion, defaults и удаления неизвестных полей, с ajv-formats. Для Draft 2020-12 используется отдельный [Ajv2020](https://ajv.js.org/json-schema.html#draft-2020-12). Версии двух runtime-зависимостей и их транзитивных пакетов зафиксированы lockfile.

`sessionId`: `^[a-z0-9][a-z0-9_-]{0,63}$`; ID требования: `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`. Префикс папки `session-` допускает даже ID `con` на Windows. Неизвестные поля, включая feedback/reviews внутри отчёта, отклоняются на любом уровне. Все числа-счётчики ограничены безопасными целыми JS. RFC 3339 требует timezone (`Z` либо `±HH:MM`); leap second учитывается при сравнении дат.

Первый отчёт имеет `revision: 1`. Следующая публикация — строго предыдущая +1, с тем же sessionId и прежними ID для прежних требований. Повтор структурно идентичного текущего JSON (порядок ключей/отступы несущественны) — 200. Изменение содержимого той же ревизии, откат или пропуск — 409. Несовместимое изменение формата требует нового schemaVersion.

Создайте отдельный `report-v2.json`, поменяйте revision на 2 и publishedAt на фактическое UTC-время, затем опубликуйте тем же PUT. Сервер не переписывает feedback при новой ревизии — сохраняются **те же байты**, версия, комментарии и оценки. Skill не должен публиковать feedback, выставлять человеку accepted или закрывать его замечания. Сам skill в этот этап не входит.

Старые accepted/changes_requested считаются в UI устаревшими, пока человек явно не оценит текущую ревизию. Pending остаётся pending. Комментарии сохраняют исходные UUID, requirementId/title, reportRevision и createdAt, даже после редактирования и удаления требования из отчёта. Новые замечания и статусы для отсутствующих требований запрещены; существующие комментарии можно редактировать и разрешать.

Лимиты: 5 MiB UTF-8 на report/feedback; 64 KiB на запрос мутации feedback; 200 требований; по 30 references в implementation и context, 20 verification на требование; 50 limitations; 1000 comments и reviews на сессию. Текстовые лимиты закреплены в схемах: title 200, основной текст 20000, source.reference 2000, path/symbol/git 1024, snippet 30000, comment 4000 Unicode code points. Необязательные тексты при наличии могут быть пустыми; обязательные тексты содержат непробельный символ, кроме snippet (он должен быть непустым). UTF-8 байтовый лимит проверяется отдельно.

Фрагмент и обе границы строк присутствуют вместе. Диапазон включительный; CRLF считается LF, один завершающий перевод строки допустим. Путь — только относительная метка: без `..`, `.`, пустых сегментов, абсолютного пути, backslash, двоеточия и control characters. Сервер не открывает исходники по этим меткам. Ссылки и текст репозитория отображаются обычным текстом; credentials в git URL передавать нельзя.

Просмотр кода показывает версии рядом: `side: "before"` слева, `side: "after"` справа. Для сравнения передавайте обе ссылки в `implementation.references` с одинаковыми `file` и `symbol`, но собственными диапазонами строк и точными снимками `snippet`. Повторные фрагменты одного символа сопоставляются по порядку строк. Единственная оставшаяся пара одного файла может иметь разные имена символов. Неоднозначные фрагменты остаются отдельными карточками. Пример пары — в `examples/report.json`.

Удалённые строки выделяются красным, добавленные — зелёным; изменённые фрагменты внутри строки имеют более яркий фон. Неизменённый контекст выравнивается между версиями. В заголовке — число добавленных/удалённых строк; файл можно свернуть, каждую версию скопировать отдельно. На узком экране сравнение прокручивается внутри карточки. Если одной версии нет, показывается «Без сравнения»; отсутствующий снимок не считается пустым файлом. Старая версия берётся из отчёта, а не из локального Git или предыдущей ревизии отчёта. Для очень больших несхожих фрагментов детализация внутри изменённого блока ограничена, чтобы просмотр оставался отзывчивым.

Неизменённые утилиты, зависимости и ранее принятые решения помещайте в отдельный необязательный блок `requirements[].context`: `{ "summary": "Что уже существовало и как используется", "references": [...] }`. При наличии блока обязательны summary и references; массив может быть пустым для текстового пояснения. Ссылки содержат file, необязательный symbol и согласованную тройку startLine/endLine/snippet, без поля side. UI показывает блок «Контекст» перед «Реализацией», а его фрагменты — одной колонкой с меткой «Существующий код», без меток старой/новой версии и подсветки изменений. Прежние Report v1 без context поддерживаются.

`implementation.summary` и `implementation.references` должны описывать сделанные изменения. Например, при переходе на общую утилиту изменённые вызовы и удалённая локальная функция относятся к реализации, а существовавшая общая утилита — к контексту. Не представляйте её как вновь созданный код. Пример обоих блоков — в `examples/report.json`.

## HTTP API

Все JSON-тела требуют `Content-Type: application/json` (charset допустим). Если токен настроен, **каждый** API-запрос требует `Authorization: Bearer <token>`, включая localhost. Запросы CLI без Origin допустимы. При наличии Origin он должен совпадать с origin сервера. Статические файлы доступны без токена, пользовательских данных в них нет.

| Метод | Путь | Ответ |
| --- | --- | --- |
| GET | `/api/health` | `{service:"reviewmaster",status:"ready",apiVersion:1}`, прежние auth/Host/Origin |
| GET | `/api/sessions` | `{sessions: [...]}`, publishedAt по убыванию, затем sessionId |
| GET | `/api/sessions/:sessionId` | Согласованный `{report, feedback, workflow, gate}` |
| GET | `/api/sessions/:sessionId/feedback` | Полный Feedback |
| PUT | `/api/sessions/:sessionId/report` | 201 при создании, иначе 200, `{sessionId, revision}` |
| POST | `/api/sessions/:sessionId/comments` | 201, полный Feedback |
| PATCH | `/api/sessions/:sessionId/comments/:commentId` | 200, полный Feedback |
| PUT | `/api/sessions/:sessionId/reviews/:requirementId` | 200, полный Feedback |
| GET | `/api/sessions/:sessionId/workflow` | `{workflow,gate}` |
| POST | `/api/sessions/:sessionId/review-submit` | 201 впервые / 200 повтор, `{submissionId,workflow,replayed}` |
| GET | `/api/sessions/:sessionId/submissions/:uuid` | Immutable Submission v1 |
| POST | `/api/sessions/:sessionId/workflow-actions` | disable/cancel/retry с expectedWorkflowVersion |
| POST | `/api/sessions/:sessionId/agent-status` | Только verifying активного run |

В awaiting_review интерфейс предлагает «Принять реализацию» и «Отправить замечания агенту» с причинами блокировки. Комментарий сам по себе агента не запускает. approve требует актуального accepted всех требований и отсутствия open comments; request_changes — открытых содержательных замечаний. Новые замечания во время выполнения относятся к следующему ревью. После новой ревизии человек повторно выставляет оценки и самостоятельно разрешает замечания.

Пример review-submit: `{"decision":"request_changes","expectedReportRevision":1,"expectedFeedbackVersion":2,"submissionId":"11111111-1111-4111-8111-111111111111"}`. Тот же UUID с тем же содержимым идемпотентен; иное содержимое — 409. Подробные примеры, регистрация, manual/automatic режимы, run headers и recovery — в AGENT-INTEGRATION.md.

Каждая мутация feedback требует `expectedFeedbackVersion` и `expectedReportRevision`. Проверка выполняется внутри очереди сессии. Успешное изменение увеличивает version на 1. Неизменяющий PATCH/PUT возвращает прежнюю версию после проверки expected. Пример трёх payload:

```json
{"expectedFeedbackVersion":0,"expectedReportRevision":1,"requirementId":"R-001","text":"Проверь нагрузку на UI."}
```

```json
{"expectedFeedbackVersion":1,"expectedReportRevision":1,"status":"changes_requested"}
```

```json
{"expectedFeedbackVersion":2,"expectedReportRevision":1,"status":"resolved","text":"Уточнённый текст замечания"}
```

Это соответственно POST comments, PUT reviews/R-001 и PATCH comments/<UUID>. Метаданные, timestamps и ID устанавливает сервер. PATCH допускает text и/или status (`open`, `resolved`); остальные поля менять нельзя.

При 409 клиент читает актуальный снимок, сохраняет черновик и предлагает явно использовать текущую версию после проверки данных. Он не повторяет конфликтующую запись автоматически. При потере ответа на POST запись могла сохраниться: сначала перечитайте список замечаний, затем решите, требуется ли новая отправка. Черновики находятся в памяти вкладки; после перезагрузки они не гарантируются. Формы не подменяют исходную ревизию при polling. Черновик к удалённому требованию остаётся доступен для копирования, но отправка блокируется.

Ошибки имеют вид `{"error":{"code":"...","message":"...","details":...}}`. Валидация возвращает JSON Pointer проблемного поля. Коды: 400 валидация/JSON/ID; 401 токен; 403 Origin/Host; 404 неизвестный объект/маршрут; 405 метод (с Allow); 409 конфликт; 413 размер; 415 Content-Type/encoding; 500 сохранённые данные/файловая система. API не кешируется; CSP и nosniff заданы на всех ответах. Сессии и документы через symlink/junction отвергаются. Произвольный доступ к файлам и запуск команд не предоставляются.

## Проверки

`npm test` запускает node:test: контракт, файловое хранилище, API и lifecycle. Все изменяемые данные создаются в `os.tmpdir()` и удаляются; пользовательский data dir не используется. Ошибка записи до rename инъецируется в тестах, отдельно проверяется реальный перезапуск Node-процесса и ожидание активной записи при закрытии.

Дополнительный браузерный smoke runner — `scripts/browser-smoke.mjs`. Playwright не является runtime-зависимостью приложения и не нужен для `npm ci`, `npm test`, `npm start`. Если он уже установлен как тестовый инструмент, задайте `PLAYWRIGHT_MODULE` (имя модуля или `file:` URL его `index.mjs`) и при необходимости `BROWSER_EXECUTABLE` (путь к совместимому Chromium/Edge), затем:

```sh
node scripts/browser-smoke.mjs
```

Runner использует два независимых процесса браузера, временное хранилище и свободные порты, сохраняет screenshots в `.test-artifacts/screenshots`. Проверяет polling, черновики/фокус/скролл, stale/removed, редактирование, XSS, потерю ответа после записи, ошибку диска, смену сессии при задержанном polling и ввод токена. Во время такого теста не требуется запускать основной сервер. Для интерактивной проверки на двух разных устройствах всё равно требуется реальный LAN smoke test.

Фактические результаты, границы проверки и технические решения: [IMPLEMENTATION-REPORT.md](IMPLEMENTATION-REPORT.md).
