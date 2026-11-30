# ReviewMaster — отчёт о Human-in-the-loop workflow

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
