# Application API

`createApplication(runtimeAdapters)` создаёт единственную application boundary для
CLI и desktop application host. Публичные DTO и `ApplicationApi` доступны из
`@music-downloader/application/contracts`; этот entrypoint не импортирует Node
composition root.

`runtimeAdapters` позволяет передать `manifestStore`, `credentialStore`, каталог
состояния, logger, diagnostics, processing hooks и concurrency. Поле `logging`
принимает host-конфигурацию `level` (`error`…`trace`, по умолчанию `info`),
`filePath` и `debug`. При `filePath` уже отредактированная JSONL-запись синхронно
добавляется в stderr и указанный файл; stdout для logging не используется. Путь
проверяется при создании, parent-каталоги не создаются, а ротация, retention и
расположение по умолчанию не определяются application. Нельзя сочетать injected
`logger` с `logging.level` или `logging.filePath`; `logging.debug` с injected
logger допустим. Без override root
создаёт `SqliteManifestStore`, определяет каталог через `resolveStateDirectory`,
использует `CliCredentialStore`, structured logger и Yandex provider. При
`providerOverride` default provider, native keyring и browser/device-auth не
создаются: это путь mock provider для тестов и E2E.

`concurrency` принадлежит экземпляру application и ограничена диапазоном 1–8;
все его job используют один scheduler. Разные экземпляры не делят подписки,
provider или последовательности событий.

`diagnostics()` создаёт doctor snapshot с application-owned checks внутри
`DiagnosticsDto.configuration`: runtime, provider/auth/account, metadata и audio
variants canary, manifest store, filesystem и optional FFmpeg. DTO содержит только
safe status/code и provider schema version; credentials, account ID, signed URL и
native ошибки туда не переносятся. Проверка не открывает audio stream и не меняет
manifest или credentials storage.

Каждая команда возвращает versioned `ApplicationResult`. Исключения нормализуются
в JSON DTO `code/message/retryable`; credentials, signed URL и runtime objects в
DTO не попадают. При `logging.debug: true` `error.details.debug.stack` содержит
только безопасный header нормализованной ошибки и её frames, прошедшие редакцию;
исходный stack и cause библиотек не переносятся. В обычном режиме этого поля и
stack в stderr нет. `logout` завершается успехом только после provider
logout. `preview` получает metadata и artwork через provider, возвращая artwork
как MIME и base64, и не открывает audio stream.

`createDownload` сначала создаёт manifest и публикует `job.created`,
`entity.resolved`, `plan.created`, затем ожидает `manager.run` и возвращает
конечный snapshot. `resume` и `retry` возвращают snapshot после применения
команды и запуска фоновой работы; дальнейшее наблюдение выполняется через
`getJob` и `subscribe`. `pause` использует shutdown собственного manager, а
`cancel` следует существующему control path core. Успешный `shutdown` ждёт
bounded release; terminal event сам по себе release не доказывает.

`listJobs` и `getJob` используют только `ManifestStore.list/read/readLeaseState`.
Это независимые snapshots без общей транзакции и без writer capability. Для
`active` lease snapshot содержит `leaseAlive=true`, для `inactive` — `false`.
Если `unknown` меняет агрегированный status, команда возвращает безопасный
`DOWNLOAD_ERROR`; отсутствующий job в `getJob` возвращается как `data: null`.

Ошибки команд управления могут дополнять `code` полем `error.details.reason`:

| `reason`                    | `code`             | Значение                                                                          |
| --------------------------- | ------------------ | --------------------------------------------------------------------------------- |
| `JOB_NOT_FOUND`             | `VALIDATION_ERROR` | Job для `pause/resume/retry/cancel` отсутствует; его каталог не создаётся.        |
| `LEASE_HELD_BY_OTHER_OWNER` | `VALIDATION_ERROR` | `resume` запущенного job отклонён при наблюдаемой живой аренде другого владельца. |
| `OWNER_ACK_TIMEOUT`         | `DOWNLOAD_ERROR`   | Запрос переслан при живой аренде, но подтверждение владельца не получено вовремя. |

Причины не меняют `schemaVersion: 1`, не содержат данные владельца и имеют
`retryable: false`. `details` расширяется независимыми необязательными ключами;
клиенты игнорируют неизвестные ключи и причины, сохраняя обработку по `code`.
`resume` paused job по-прежнему пересылается владельцу. Отказ в receipt сохраняет
исходный `code` без причины; неподтверждённая аренда также не получает lease-признак.
`OWNER_ACK_TIMEOUT` означает только отсутствие подтверждения: запрос остаётся
в inbox и может быть применён текущим или следующим владельцем. Проверяйте
состояние через `getJob`; отображение причины и exit code относятся к клиентам.

Default download adapter использует текущую filesystem-классификацию:
отсутствующий путь — `absent`, обычный файл — `valid`, другая запись — `invalid`.
Запись проверяет EOF и ожидаемый размер, finalization сохраняет атомарный rename.
Штатный composition root подключает metadata writer и проверку аудио.
`runtimeAdapters.processing` полностью заменяет эти hooks; при собственном
adapter host отвечает за обработку и соответствующие события.

## Каталог исполнителя

`DesktopApplicationApi.startArtistPreview(source)` получает профиль и одну страницу по 20 треков. `loadArtistPreviewPage(previewId)` возвращает следующую порцию, `loaded`, `total`, `complete`; строки содержат только публичные metadata. Снимок принадлежит текущему аккаунту и source, хранится в application и закрывается через `closeArtistPreview(previewId)`, при новом resolve/start, авторизации, logout, shutdown или через 15 минут бездействия.

`artistPreviewQualities(previewId, trackIds)` принимает до четырёх уникальных выбранных ID завершённого каталога, возвращает публичные счётчики покрытия и ошибки отдельных песен. Аудиопотоки не открываются, ключи вариантов и URL в DTO не передаются. Покрытие использует ту же политику форматов, что обычный `preview`.

Desktop `createDownload` для artist требует `artistPreviewId` и непустой уникальный `artistTrackIds`; `trackPositions` запрещён. Metadata и порядок берутся из снимка. У других источников artist-поля запрещены, выбор позиций сохраняет обычную семантику. CLI `download` собирает все страницы без preview handle. Immutable plan и effective snapshot с ID сохраняются в SQLite v4, временный handle не сохраняется. Replay artist создаёт новое задание из сохранённого плана без нового обхода каталога.

Папка исполнителя сохраняется при выборе одной песни; общий `cover.jpg` и `.m3u8` для artist не создаются. Портрет кэшируется в account/schema namespace, страницы каталога и варианты аудио всегда читаются живыми запросами.

## Локальный cache metadata

`createApplication` по умолчанию хранит metadata и artwork в `stateDir/cache` пять минут. Ключ хешируется с provider, текущим account и `PROVIDER_SCHEMA_VERSION`; cache обходит запрос при отсутствии account и не используется provider override без явных `cache.providerId` и `cache.schemaVersion`.

`cache.ttlMs: 0` отключает cache, а `cache.now` предназначен для управляемых часов в host-тестах. Diagnostics продолжает обращаться к исходному provider, поэтому live auth probe не получает старые metadata.

`clearApplicationCache({ stateDir })` возвращает `ApplicationResult<null>` и удаляет только каталог cache. Audio, download info, ссылки на поток, manifest, скачанные файлы и job artwork snapshot не попадают под эту операцию.
