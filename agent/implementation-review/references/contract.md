# Implementation Review v1 — integration reference

Portable contract excerpt from the user's `implementation-review-mvp.md`, sections 5–6, supplemented by the implemented application's README and `AGENT-INTEGRATION.md` (workflow integration v1, 2026-11-30). See [workflow.md](workflow.md) for the new orchestration contract. Actual `schemas/report.schema.json`, `schemas/feedback.schema.json` and `server/validation.mjs` in the viewer repository are authoritative. Do not silently adapt to a different schemaVersion. Read those files whenever available; do not generate or modify them in the target project. The examples below are fixtures, not real evidence.

## Connection and preparation

Use the semantic MCP contract described in [workflow.md](workflow.md); authoritative runtime schemas are in the installed application. Do not generate HTTP requests in MCP mode. The server and local data may be separate; trusted paths and credentials are configured by the operator. Report v1 and Feedback v1 below are unchanged.

`prepare_report`: the draft is Report v1 except publishedAt and snippet may be omitted. For ranged implementation references supply file, side, startLine, endLine, optional symbol; context references omit side. It extracts exact after/context source from current worktree and before from resolved full git.baseCommit, validates schema and baseline, writes a new private report file (no overwrite). File-only references omit all three range/snippet fields. Inspect the materialized file before publication. No ignored-untracked after/context evidence, symlink/submodule evidence or oversized source; disclose unsupported worktrees rather than silently exclude code.

`verify_report` checks matching baseline, schema, evidence and actual repository fingerprint; `publish_report` rechecks, performs the appropriate atomic feedback precondition, confirms saved report/workflow and records a local receipt. Neither exact evidence nor fingerprint proves semantic correctness or attribution. Never mutate feedback. Use expectedFeedbackVersion only as described in workflow.md. Preserve exact report and publishedAt on uncertain result; reconcile via get_session(view:"snapshot") before identical retry.

`get_session` defaults to metadata; request view:"snapshot" for consistent report/feedback/workflow/gate exported as a private file. `get_submission`/resume_context export the immutable submitted snapshot, not live feedback. Read the actual private artifact, don't treat metadata as a complete report.

## Local requirements baseline

See [baseline.md](baseline.md). The baseline is not a Report field and is never published. MCP requires it for preparation, verification and publication. Use exact effective IDs/title/description/source and recorded comparison base, retain original obligations and amendments. Semantic acceptance criteria and human authorization remain the agent's responsibility.

## Mandatory separation of implementation and context

Report v1 now supports optional `requirements[].context: {summary, references}` (schemaVersion remains 1). Implementation summary and references must describe **actual attributable task changes only**. Before selecting each fragment, inspect its actual diff against the original task comparison base, including task commits, staged/unstaged/untracked changes; exclude pre-existing dirty changes. A changed file alone is not proof that a cited symbol changed. Use `git diff --no-ext-diff --unified=0 <resolved-base-commit> -- <relative-file>` to locate tracked changed ranges, then inspect source and scope (including moves/renames). Do not guess attribution when baseline evidence is insufficient; disclose uncertainty.

- Changed imports, calls, wiring, definitions, tests and configuration: implementation references with actual `side: "before"` / `"after"` as applicable. Include only necessary adjacent unchanged lines. Removed code uses before; do not fabricate an after snapshot.
- Relevant existing unchanged helpers, contracts, dependencies, tests or decisions: context summary and references, even if they are in a changed file. Context references have `file`, optional `symbol`, and optional inclusive `startLine`, `endLine`, `snippet` (all three together in prepared reports). **No side field**. Context snippets come from current source. Both summary (nonblank) and references (0–30) are required when context exists; omit the block if unnecessary.
- Example: replacing a local formatter with an existing shared formatter: implementation contains changed import/call and removed local definition; context contains the unchanged shared formatter. Say reused, not created. If the shared formatter was itself modified, show its changed range in implementation.
- If a requirement was already satisfied, explicitly say no change was necessary, use empty implementation references when appropriate, and cite existing evidence as context. Do not invent before/after pairs. Actual test execution remains verification.
- In every revision use the original task baseline, not the preceding report: earlier task changes still present remain implementation. Reclassify inaccurate references from previous reports; do not hide real changes in context.

Before publishing, audit every implementation reference for an attributable change within the cited range or actual file-level operation; move relevant unchanged standalone fragments into context and correct misleading summaries. Verify context relevance and absence of task changes. Context does not count toward reverse change coverage. Exact snippet/schema validation alone does not establish attribution.

## Normative fields and invariants

### 5.1. Общие правила

- Формат: JSON UTF-8. Все ключи и enum-значения — английские, пользовательские тексты могут быть на любом языке.
- Схемы: Draft 2020-12, `additionalProperties: false` для всех объектов, включая вложенные. Неизвестные поля отклоняются. Не делать coercion типов и не удалять неизвестные поля автоматически.
- Обязательные поля должны присутствовать. Необязательные поля можно опустить, но нельзя подменять `null`, если это не предусмотрено схемой.
- `schemaVersion`: целое число, строго `1` для текущих схем. `report.revision` и `feedback.version` — независимые счётчики.
- `sessionId`: строка по regex `^[a-z0-9][a-z0-9_-]{0,63}$`. Уникальна в рамках каталога данных; например `pdf-global-search-42`. Разные задачи, даже в одном репозитории, имеют разные sessionId.
- `requirementId` (поле `id` внутри требования): строка по regex `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`, регистр значим. Например `R-001`, `MR-42`.
- `commentId`: UUID, генерируется сервером с помощью `crypto.randomUUID()`.
- Все даты: строки RFC 3339 `date-time`, timezone обязателен; сервер генерирует их в UTC (`new Date().toISOString()`). Время публикации формирует агент/публикатор и оно не используется для определения порядка ревизий.
- Все целочисленные счётчики и номера строк должны быть безопасными целыми числами JS (`Number.isSafeInteger`), с нижней границей из таблиц ниже.
- Все обязательные текстовые поля, кроме фрагмента кода, должны содержать хотя бы один непробельный символ. Ограничения длины и размера применять до записи.
- Рекомендуемые границы MVP: заголовок 200 символов, описание/summary/rationale/originalText 20 000, source.reference 2 000, путь и symbol 1 024, snippet 30 000, текст комментария 4 000, 200 требований, по 30 ссылок на код в implementation и context и 20 verification-записей на требование, 1 000 комментариев и 1 000 review-записей на сессию. Максимум 5 MiB на документ отчёта или feedback в UTF-8, 64 KiB на запрос изменения feedback. Закрепить ограничения в схемах и HTTP/storage-валидации; для optional verification.evidence, knownLimitations и source/verification текста использовать соответствующий текстовый лимит 20 000, для knownLimitations — максимум 50 элементов.

### 5.2. `report.schema.json`

Корневой объект `Report`:

| Поле | Тип | Обяз. | Значение |
| --- | --- | --- | --- |
| `schemaVersion` | const 1 | Да | Версия формата |
| `sessionId` | string | Да | Стабильный идентификатор задачи |
| `revision` | integer >= 1 | Да | Номер публикации: первая — 1, следующие +1 |
| `title` | string | Да | Название фичи, бага или MR |
| `description` | string | Нет | Контекст задачи целиком |
| `publishedAt` | date-time | Да | Время формирования публикации |
| `git` | GitContext | Нет | Контекст репозитория, информационный |
| `requirements` | Requirement[] | Да | Список требований, от 1 элемента |
| `knownLimitations` | string[] | Нет | Общие ограничения результата |

`GitContext`: объект с необязательными строками `repository`, `branch`, `baseCommit`, `headCommit` (каждая до 1024 символов). Дополнительно допустимо `workingTreeDirty: boolean` (необязательно). Если hash неизвестен, поле опустить. `headCommit` не гарантирует, что незакоммиченные изменения входят в коммит. Не использовать git-метаданные для чтения файлов или выполнения команд. Не передавать credentials в URL репозитория.

`Requirement`:

| Поле | Тип | Обяз. | Значение |
| --- | --- | --- | --- |
| `id` | requirementId | Да | Стабильный идентификатор |
| `title` | string | Да | Короткое название |
| `description` | string | Да | Требование к ожидаемому поведению, а не пересказ реализации |
| `source` | RequirementSource | Да | Происхождение требования |
| `context` | Context | Нет | Существовавший неизменённый код и решения |
| `implementation` | Implementation | Да | Фактические изменения задачи и текущая оценка |
| `verification` | Verification[] | Нет | Сведения о проверках, если есть |

`RequirementSource`:

| Поле | Тип | Обяз. | Значение |
| --- | --- | --- | --- |
| `kind` | enum | Да | `user_story`, `user_request`, `agent_discovered`, `mr_review`, `human_review` |
| `reference` | string | Нет | ID user story, ссылка/ID MR-комментария или ID human feedback |
| `originalText` | string | Нет | Оригинальный текст требования/замечания, если доступен |

`user_story` — готовая декомпозиция от аналитика; `user_request` — прямое указание человека; `agent_discovered` — требование, выявленное агентом в процессе работы; `mr_review` — замечание внешнего ревьюера; `human_review` — новое требование, возникшее из обратной связи в этом инструменте. Не выдавать самостоятельно выявленные требования за исходные требования аналитика. Не нужно превращать каждое замечание в отдельное требование: обычно оно остаётся в feedback исходного requirement.

`Implementation`:

| Поле | Тип | Обяз. | Значение |
| --- | --- | --- | --- |
| `status` | enum | Да | `implemented`, `partial`, `missing` |
| `summary` | string | Да | Что фактически реализовано или чего не хватает |
| `rationale` | string | Нет | Почему выбран подход, существенные компромиссы |
| `references` | CodeReference[] | Да | Фактически изменённые задачей файлы и фрагменты; допустим пустой массив |

`CodeReference`:

| Поле | Тип | Обяз. | Значение |
| --- | --- | --- | --- |
| `file` | string | Да | Относительный путь файла от корня репозитория, разделитель `/` |
| `side` | enum | Да | `after` (текущая версия) или `before` (до изменения/удаления) |
| `symbol` | string | Нет | Название функции, класса, хука и т. п. |
| `startLine` | integer >= 1 | Условно | Начальная строка (включительно) |
| `endLine` | integer >= 1 | Условно | Конечная строка (включительно) |
| `snippet` | string | Условно | Точный снимок исходного кода в указанном диапазоне |

Правила CodeReference:

- `startLine`, `endLine`, `snippet` либо присутствуют все вместе, либо отсутствуют все вместе (ссылка на файл целиком без фрагмента).
- `endLine >= startLine`; количество строк snippet должно соответствовать диапазону включительно. Считать строки после нормализации CRLF в LF; допускается один завершающий перевод строки как терминатор последней строки. Пробелы и отступы внутри сохранять. Пустой фрагмент не принимать (ссылка без фрагмента допустима).
- `file` — только путь-метка, не команда и не URL. Запретить абсолютные пути, drive letters, обратный слеш, пустые сегменты, `.` и `..`, управляющие символы, двоеточие. Сервер не открывает файлы репозитория по этим значениям.
- Снимок кода хранится непосредственно в JSON. Это делает отчёт независимым от дальнейших изменений working tree и даёт возможность проверять его с другого ПК без доступа к репозиторию.
- Не вставлять придуманный, переформатированный или сокращённый многоточиями код вместо фактического фрагмента. Если необходимы две несмежные части, использовать две references.
- Одно требование может иметь несколько references; один и тот же файл/фрагмент может фигурировать в нескольких требованиях. Для MVP повтор небольших фрагментов допустим; отдельную таблицу implementations не вводить.
- Пустые references разрешены, например для `missing`. Для `implemented` без references UI должен показать предупреждение «Нет ссылок на код», но не отвергать отчёт: возможны задачи без подходящего текстового фрагмента. Статус не является доказательством корректности.

`Verification` (опциональная информация, которую агент передаёт в отчёте; сервер не запускает проверки):

| Поле | Тип | Обяз. | Значение |
| --- | --- | --- | --- |
| `type` | enum | Да | `unit_test`, `integration_test`, `manual`, `command`, `other` |
| `status` | enum | Да | `passed`, `failed`, `not_run` |
| `description` | string | Да | Что проверялось или должно проверяться |
| `evidence` | string | Нет | Команда, результат, тестовый файл или краткий лог |

Нельзя показывать `implemented` как «тесты пройдены». Отсутствие verification означает отсутствие предоставленных сведений, а не успешную проверку.

### 5.3. Пример валидного `report.json`

Демонстрационные данные, не связанные с реальным репозиторием. Использовать как fixture в `examples/report.json`.

```json
{
  "schemaVersion": 1,
  "sessionId": "pdf-global-search",
  "revision": 1,
  "title": "Глобальный поиск по PDF",
  "description": "Поиск должен работать независимо от текущей страницы документа.",
  "publishedAt": "2026-11-29T10:00:00Z",
  "git": {
    "repository": "demo/frontend",
    "branch": "feature/pdf-global-search",
    "workingTreeDirty": true
  },
  "requirements": [
    {
      "id": "R-001",
      "title": "Поиск по всем страницам",
      "description": "Найти совпадения на страницах, которые не отображаются в viewport.",
      "source": {
        "kind": "user_story",
        "reference": "US-42",
        "originalText": "Поиск должен выполняться по всему документу."
      },
      "context": {
        "summary": "Утилита extractText уже существовала и не менялась.",
        "references": [{"file": "src/utils/pdfText.ts", "symbol": "extractText"}]
      },
      "implementation": {
        "status": "implemented",
        "summary": "Текст извлекается через PDF.js для каждой страницы независимо от React-компонента страницы.",
        "rationale": "Поиск не должен зависеть от жизненного цикла отображаемых страниц.",
        "references": [
          {
            "file": "src/hooks/usePdfSearch.ts",
            "side": "after",
            "symbol": "searchDocument",
            "startLine": 42,
            "endLine": 46,
            "snippet": "for (let i = 1; i <= pdf.numPages; i++) {\n  const page = await pdf.getPage(i);\n  const content = await page.getTextContent();\n  pages.push(extractText(content));\n}"
          }
        ]
      },
      "verification": [
        {
          "type": "manual",
          "status": "not_run",
          "description": "Найти слово на последней странице, не прокручивая документ."
        }
      ]
    },
    {
      "id": "R-002",
      "title": "Отмена устаревшего поиска",
      "description": "Новый поисковый запрос не должен перезаписываться результатами старого запроса.",
      "source": {
        "kind": "agent_discovered"
      },
      "implementation": {
        "status": "missing",
        "summary": "Механизм отмены или игнорирования устаревших результатов пока отсутствует.",
        "references": []
      }
    }
  ],
  "knownLimitations": [
    "Производительность на больших документах не измерялась."
  ]
}
```

### 5.4. `feedback.schema.json`

Корневой объект `Feedback`:

| Поле | Тип | Обяз. | Значение |
| --- | --- | --- | --- |
| `schemaVersion` | const 1 | Да | Версия формата |
| `sessionId` | string | Да | ID соответствующей сессии |
| `version` | integer >= 0 | Да | Версия сохранённого feedback (начальная — 0) |
| `updatedAt` | date-time | Да | Время последней записи сервером |
| `reviews` | Review[] | Да | Явно выставленные статусы требований |
| `comments` | Comment[] | Да | Все замечания, включая resolved и относящиеся к удалённым требованиям |

`Review`:

| Поле | Тип | Обяз. | Значение |
| --- | --- | --- | --- |
| `requirementId` | requirementId | Да | ID требования |
| `requirementTitle` | string | Да | Снимок заголовка на момент выставления статуса |
| `status` | enum | Да | `pending`, `accepted`, `changes_requested` |
| `reviewedRevision` | integer >= 1 | Да | Ревизия, которую видел пользователь |
| `updatedAt` | date-time | Да | Время выставления статуса |

На каждое requirementId допускается максимум одна запись Review. Если её нет, статус считается `pending`. Статус ревью независим от статуса реализации агента. Агент не выставляет человеку `accepted` и не закрывает его замечания через публикацию отчёта.

`Comment`:

| Поле | Тип | Обяз. | Значение |
| --- | --- | --- | --- |
| `id` | UUID | Да | Стабильный ID замечания |
| `requirementId` | requirementId | Да | ID требования, к которому оно относится |
| `requirementTitle` | string | Да | Снимок заголовка в момент создания |
| `reportRevision` | integer >= 1 | Да | Ревизия, на которой замечание было создано |
| `text` | string | Да | Текст замечания |
| `status` | enum | Да | `open`, `resolved` |
| `createdAt` | date-time | Да | Время создания |
| `updatedAt` | date-time | Да | Время последнего редактирования или смены статуса |

Замечания можно редактировать и помечать resolved/open. Физическое удаление не требуется в MVP. При редактировании `id`, `requirementId`, `requirementTitle`, `reportRevision`, `createdAt` неизменны. Создание замечания само по себе не меняет статус ревью: комментарий может быть вопросом, а не требованием доработки. Принятие требования не закрывает замечания автоматически.

### 5.5. Пример `feedback.json`

Fixture состояния после добавления одного замечания и выставления статуса (две успешные записи, version 2).

```json
{
  "schemaVersion": 1,
  "sessionId": "pdf-global-search",
  "version": 2,
  "updatedAt": "2026-11-29T10:12:00Z",
  "reviews": [
    {
      "requirementId": "R-001",
      "requirementTitle": "Поиск по всем страницам",
      "status": "changes_requested",
      "reviewedRevision": 1,
      "updatedAt": "2026-11-29T10:12:00Z"
    }
  ],
  "comments": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "requirementId": "R-001",
      "requirementTitle": "Поиск по всем страницам",
      "reportRevision": 1,
      "text": "Проверь нагрузку на UI при поиске по документу из 500 страниц.",
      "status": "open",
      "createdAt": "2026-11-29T10:10:00Z",
      "updatedAt": "2026-11-29T10:10:00Z"
    }
  ]
}
```

Начальный feedback при первой публикации создаётся сервером с `schemaVersion: 1`, тем же `sessionId`, `version: 0`, `updatedAt` (время создания), `reviews: []`, `comments: []`.

### 5.6. Инварианты, не выраженные только структурной JSON Schema

Проверять отдельной семантической валидацией:

- ID требований в одном отчёте уникальны. `uniqueItems` недостаточен для проверки уникальности одного поля.
- ID комментариев уникальны, requirementId в reviews уникальны.
- `sessionId` в обоих документах равен ID сессии из маршрута/каталога.
- Номер ревизии монотонен; не допускаются пропуски или откат. Версии feedback увеличивает только сервер.
- Ссылки на код корректны по межполевым правилам диапазона строк и безопасным относительным путям.
- `reviewedRevision` и `reportRevision` в feedback не больше текущей ревизии отчёта. Старые revision допустимы.
- Ссылки старых reviews/comments на отсутствующие в новом отчёте требования допустимы; новые комментарии и новые статусы можно создавать только для существующих требований.
- Серверные timestamps для записей feedback должны быть корректными, `updatedAt >= createdAt` у комментария.
- Ограничивать размер сериализованных документов до записи.

## 6. Ревизии отчёта и сохранение обратной связи

Правила публикации:

1. Первая публикация с новым sessionId допускается только с `revision: 1`. Сервер создаёт каталог, начальный feedback и report.
2. Следующая публикация допускается только с `revision: currentRevision + 1`. Повтор той же ревизии с тем же JSON (сравнение структурного содержимого, не байтов/отступов) — идемпотентный успех. Та же ревизия с другим содержимым, пропуск или откат — конфликт `409`.
3. `feedback.json` при успешной новой публикации не перезаписывается. Его `version` не изменяется.
4. Будущий skill должен сохранять прежние ID для тех же требований, не переиспользовать ID для смыслово других требований, выдавать новые ID только новым требованиям. Сервер не способен автоматически установить семантическую эквивалентность.
5. Если требование отсутствует в новом отчёте, его старые комментарии и статус остаются в feedback. Интерфейс показывает их в разделе «Требования, отсутствующие в текущей ревизии» с сохранённым заголовком. Старое замечание можно редактировать и разрешать, новый статус отсутствующему требованию не выставляется.

**Консервативная стратегия повторного ревью:** если текущая ревизия больше `reviewedRevision`, старый `accepted` или `changes_requested` отображается как устаревший («требуется повторная проверка»), с показом прошлого статуса и номера ревизии. Не считать его текущим принятием. Явный/неявный pending остаётся pending. При новой оценке сервер записывает текущую ревизию. Статус `stale` вычисляет UI, он не записывается в feedback. Выборочный сброс только реально изменившихся требований — следующая версия, не MVP.

Комментарии остаются открытыми/закрытыми независимо от номера ревизии; показывать, к какой ревизии они относятся. Не считать комментарий решённым только из-за изменения кода.

## Integration and recovery

See [workflow.md](workflow.md) for the actual semantic operations, safe retry and managed/manual handoff. The compatibility CLI is documented separately in [legacy-cli.md](legacy-cli.md) and is never an automatic fallback. The human owns feedback and review submissions; do not read/write server storage directly or use undocumented endpoints.
