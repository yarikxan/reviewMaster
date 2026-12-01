# Запуск ReviewMaster и Review Bridge

Node.js 22+, зависимости `npm ci`. Если npm блокируется локальной политикой менеджера версий, не отключайте её: исправьте установку менеджера отдельно. При уже установленных зависимостях проверки/запуск доступны напрямую через node. Сервисов, firewall или системных настроек разработка не устанавливает.

## MCP не является отдельной фоновой службой

Установить зависимости приложения обычным `npm ci`; MCP запускается host-клиентом как `node /absolute/path/to/ReviewMaster/mcp/index.mjs` (также есть `npm run mcp`). Для host предпочтителен прямой Node, stdout занят протоколом. Не добавлять MCP в launchd/Task Scheduler/systemd как постоянно работающий daemon. Server/Bridge по-прежнему могут быть отдельными существующими службами.

Перед запуском MCP доверенный launcher задаёт существующий Git root `REVIEWMASTER_WORKSPACE`, private `REVIEWMASTER_ARTIFACT_DIR` вне worktree, локальный `AGENT_REVIEW_DATA_DIR` вне worktree, согласованные URL/token. Global multi-repo установка может использовать JSON `REVIEWMASTER_WORKSPACES`; roots не выводятся из аргументов модели/cwd. Для LAN используется существующий сервер и token; ensure_server не стартует локальную замену недоступному LAN. MCP не меняет bind/firewall/sandbox/ACL. На Windows приватный ACL каталогов задаётся оператором.

[Пример MCP Codex config](examples/codex-mcp.toml), полный [контракт](MCP-CONTRACT.md) и [handoff](MCP-AGENT-HANDOFF.md). В Codex env_vars должны быть разрешены runtime workspace/artifacts/session/submission/run/snapshot/identity/token: иначе resumed MCP не получит доверенный контекст. Не закреплять run/session/workspace статическими env значениями.

Bridge по умолчанию работает в `integrationMode:"cli"`. После отдельного подключения и real E2E можно указать `"mcp"` и существующий `artifactDir` в private Bridge config. MCP instructions требуют остановки при недоступном MCP без HTTP fallback. Bridge сохраняет прежние sandbox/approval profiles. Изменения пользовательского Codex config, hooks и регистраций этой задачей не выполнялись; installed CLI не авторизован, real MCP/Codex resume не подтверждён.

Откат: дождаться idle/остановить Bridge, вернуть integrationMode=cli, отключить MCP entry и новые hooks согласованно с backup. Не удалять данные, baseline/submission/receipts или locks; uncertain run сначала сверить локально. Startup MCP failure пишет общий безопасный stderr: проверить Node/dependencies/существование trusted directories, затем health. При RECEIPT_WRITE_FAILED проверить private storage/ACL и фактическую серверную публикацию; draft сохраняется, handoff не считать успешным.

## Ручной и отдельный фоновый процесс

```sh
node server/index.mjs
```

Работа в foreground, остановка Ctrl+C. Для независимого от терминала процесса:

```sh
node scripts/ensure-server.mjs
```

Команда идемпотентна: health → startup.lock → повторная health → detached Node → ready. Конкурирующие ensure не создают дополнительных слушающих процессов. Server имеет server.lock на data dir, в том числе при ручном запуске. Чужой занятый порт/ошибка token/configuration дают ошибку, без завершения процессов. Лог находится в dataDir/server.log, PID — в dataDir/server.lock. Лог не содержит token/тел запросов; локальный путь data dir допустим только в локальном startup log. Ротацию лога выполняет пользователь.

Detached-процесс переживает закрытие терминала, но сам по себе не является автозапуском после reboot. Завершайте его средствами ОС, сверив PID и executable, затем при необходимости повторите ensure. Не удаляйте lock у живого процесса. После reboot умершие локальные PID освобождаются автоматически; неоднозначные/неполные locks требуют проверки.

## macOS: пользовательский launchd

Предпочтителен LaunchAgent в `~/Library/LaunchAgents`, без root и LaunchDaemon. Он работает в контексте вошедшего пользователя, доступном Codex auth, и запускается снова при следующем входе после reboot. При logout/выключенном компьютере LAN-сервис недоступен. Это соответствует [официальному описанию Apple](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html).

На целевом Mac создайте приватный env-файл, например `~/.config/reviewmaster/service.env` (chmod 600):

```dotenv
AGENT_REVIEW_HOST=0.0.0.0
AGENT_REVIEW_PORT=8765
AGENT_REVIEW_DATA_DIR=/Users/me/.agent-review
AGENT_REVIEW_TOKEN=replace-with-your-random-secret-of-at-least-32-characters
```

Подставьте настоящие абсолютные пути и случайный token. Храните его только локально. Не публикуйте env-файл и не помещайте secret в argv/plist. Node `--env-file` читает его внутри процесса. Для loopback TOKEN опционален; для LAN обязателен. Настройте private Bridge config по AGENT-INTEGRATION.md. В нём используйте нативный абсолютный codex path и сначала enabled=false.

Сгенерируйте plist **на Mac**, из checkout ReviewMaster:

```bash
node scripts/launchd-plist.mjs \
  "$HOME/.config/reviewmaster/launchd" \
  "$HOME/.config/reviewmaster/service.env" \
  "$HOME/.config/reviewmaster/bridge.private.json"
```

Генератор только создаёт два XML-файла; он не вызывает launchctl. В ProgramArguments записываются абсолютный текущий Node, env-file и пути checkout; shell, nvm init и expansion `~` не используются. После обновления/перемещения Node или checkout пересоздайте файлы. Проверьте их через plutil:

```bash
plutil -lint "$HOME/.config/reviewmaster/launchd/local.reviewmaster.server.plist"
plutil -lint "$HOME/.config/reviewmaster/launchd/local.reviewmaster.bridge.plist"
```

Установка сервера выполняется пользователем явно:

```bash
mkdir -p "$HOME/Library/LaunchAgents"
cp "$HOME/.config/reviewmaster/launchd/local.reviewmaster.server.plist" "$HOME/Library/LaunchAgents/"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/local.reviewmaster.server.plist"
launchctl print "gui/$(id -u)/local.reviewmaster.server"
node --env-file="$HOME/.config/reviewmaster/service.env" scripts/agent-client.mjs health
```

KeepAlive/RunAtLoad поддерживают процесс после входа, ThrottleInterval=30 ограничивает ошибочные рестарты. Не устанавливайте службу поверх уже работающего ручного сервера: сначала завершите его. Нет socket activation или системных сетевых изменений.

Bridge устанавливайте только после CLI login, проверки probe, публикации отчёта, register и осознанного выбора exclusiveUse/автоматики. В безопасном ручном режиме служба Bridge не нужна, используйте once. Для автоматического режима:

```bash
node --env-file="$HOME/.config/reviewmaster/service.env" bridge/cli.mjs check --config "$HOME/.config/reviewmaster/bridge.private.json"
cp "$HOME/.config/reviewmaster/launchd/local.reviewmaster.bridge.plist" "$HOME/Library/LaunchAgents/"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/local.reviewmaster.bridge.plist"
```

Условия запуска Server/Bridge не зависят от порядка: Bridge не запускает агента без ready/auth; launchd повторяет preflight после ошибки. Логи находятся в каталоге генерации, заданном как destination; строки Bridge содержат только короткий state/code, вывод Codex не сохраняется.

Для остановки перед локальным восстановлением:

```bash
launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/local.reviewmaster.bridge.plist"
```

Аналогично остановите server при резервном копировании. Для удаления из автозапуска после bootout удалите соответствующий plist из `~/Library/LaunchAgents` самостоятельно. Данные сессий не удаляются. SIGTERM активному Bridge может оставить uncertain выполнение — следуйте reconcile, не запускайте его повторно вслепую.

Генерация plist проверена на Windows как XML с абсолютными путями. Реальные launchctl, login/logout, reboot и Codex auth в LaunchAgent на macOS здесь не проверены.

## Windows

ensure работает без видимого окна и независим от терминала; это проверено тестами с реальными Node-процессами. Для явного автозапуска используйте Task Scheduler текущего пользователя: триггер At log on, действие — абсолютный нативный Node, аргументы `--env-file="C:\Users\me\.reviewmaster\service.env" "C:\work\ReviewMaster\server\index.mjs"`, Start in — каталог ReviewMaster. Выберите один экземпляр задачи и запуск без повышенных прав. Не запускайте через интерактивный PowerShell wrapper.

Для Bridge — отдельная задача с `bridge/cli.mjs serve --config "...bridge.private.json"`; сначала завершите проверки реального CLI и включите trusted exclusiveUse. Перед register/reconcile остановите задачу Bridge. Не используйте системный аккаунт: его Codex auth отличается. Регистрация Task Scheduler и reboot на Windows в рамках разработки не выполнялись.

## Linux

Возможен пользовательский systemd unit с ExecStart абсолютного Node, `--env-file=/home/me/.config/reviewmaster/service.env`, абсолютным server/index.mjs, WorkingDirectory checkout и Restart=on-failure. Отдельный unit Bridge имеет те же environment/data dir. Установка/enable — явные действия пользователя; linger, системные units и firewall не настраиваются. Такой сервис здесь не проверен.

## Восстановление и LAN

Не снимайте неоднозначные locks, пока не проверены PID/потомки и рабочее дерево. Неопределённые запуски после crash/reboot блокируют worker; `status → reconcile --executor-stopped → retry` описаны в AGENT-INTEGRATION.md. Отмена не откатывает исходники.

HTTP не шифрует token/код: используйте доверенную LAN без публичного port forwarding. Открывайте реальный IP интерфейса, не 0.0.0.0. Физическое второе устройство, firewall/VPN/AP isolation требуют отдельной пользовательской проверки. Server не изменяет эти настройки.
