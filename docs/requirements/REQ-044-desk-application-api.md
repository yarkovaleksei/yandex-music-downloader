---
schema: 1
id: REQ-044
priority: high
adrs:
  - ADR-005
  - ADR-007
  - ADR-001
---

# REQ-044 — [DESKTOP] Application API как единая граница для клиентов

## Requirement

Application layer предоставляет клиентам (CLI, desktop) единый API операций: авторизация, resolve/preview, создание и управление загрузками, история, диагностика; клиенты не обращаются к provider, не скачивают аудио, не управляют токеном и не пишут метаданные самостоятельно. API оперирует сериализуемыми DTO и версионированными событиями, токены через него не передаются, runtime-специфичные реализации подключаются через `createApplication(runtimeAdapters)`.

`DesktopApplicationApi` содержит `startArtistPreview(source)`, `loadArtistPreviewPage(previewId)`, `artistPreviewQualities(previewId, trackIds)`, `closeArtistPreview(previewId)`. Start возвращает профиль и первую страницу, load — ровно следующую страницу. Каждая команда сохраняет обычный IPC timeout; качества проверяются максимум для четырёх ID и без аудиопотоков. Снимок привязан к source и аккаунту, закрывается при новом анализе, logout, shutdown и 15 минутах бездействия.

## Rationale

UI/CLI не должны знать про Yandex API.

## Acceptance

- CLI и desktop используют один и тот же application API (общий набор тестов контракта).
- Ни `apps/cli`, ни `apps/desktop` не импортируют `packages/providers/**`, `packages/core/**`, `packages/metadata` или `packages/persistence` напрямую (проверка ESLint boundary).
- Операции application API возвращают нормализованные доменные ошибки как сериализуемые DTO с `code`; клиенты не используют `instanceof` для ошибок.
- Типы контракта application API импортируются без зависимостей от Node built-ins (проверка сборкой/lint для preload/renderer).
