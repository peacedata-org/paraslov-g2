# MentraOS: архитектура и применимость к «Пара слов» Even G2

**Главный вывод:** MentraOS — уже не только облачная платформа для приложений очков. Актуальная архитектура позволяет запускать мини-приложения непосредственно на телефоне, получать микрофонный поток, управлять дисплеем G2 и выполнять локальное распознавание. Более того, **в стабильном релизе MentraOS 3.5.0 уже присутствует русская офлайн-модель**. Для нашего проекта это одновременно конкурент, источник инженерных решений и потенциальная альтернативная платформа распространения.

### 1. Что именно проверено

Исследование на 22 декабря 2026 г. по доступным GitHub API и исходникам:

| Состояние                      | Версия                                                                                                         | SHA                                                                                                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Последний production release   | [Mentra 3.5.0](https://github.com/Mentra-Community/MentraOS/releases/tag/mentra-v3.5.0), 18 декабря            | `fb19e5d4d24e7be960868d845c2da05563e3b305`                                                                                               |
| Ветка по умолчанию `dev`       | 3.6.0 в пакетах                                                                                                | [`c843f3d9a61d226932dd146a57bbd750bfb18d46`](https://github.com/Mentra-Community/MentraOS/tree/c843f3d9a61d226932dd146a57bbd750bfb18d46) |
| Последняя найденная dev-сборка | [3.6.0-dev.2247](https://github.com/Mentra-Community/MentraOS/releases/tag/mentra-v3.6.0-dev.2247), 22 декабря | Не отождествляю с HEAD                                                                                                                   |

Релиз 3.5.0 продвинут из `3.5.0-beta.1954`; артефакты размещены на CDN Mentra. GitHub release не доказывает, что именно эта сборка уже доступна каждому пользователю Google Play/App Store.

Ниже ссылки на код зафиксированы на исследованном SHA. Для критически важных выводов про русский язык и маршрутизацию отдельно проверен стабильный тег.

### 2. Архитектура: что где работает

```text
Even G2
  ↕ BLE: управление, дисплей, микрофон
Нативный Bluetooth SDK (Kotlin / Swift)
  ↕
Mentra App (React Native / Expo)
  ├─ Engine: соединения, аудио, подписки, маршрутизация STT
  ├─ Локальный распознаватель Sherpa-ONNX
  ├─ Runtime мини-приложений
  │    ├─ background JS: session, события, рендер
  │    └─ UI WebView: React, настройки, история
  └─ Cloud Client (при необходимости)
       ↕ REST / WebSocket / UDP
     Cloud V2
       ├─ Core: пользователи, авторизация, ключи
       └─ Runtime: realtime-аудио, STT, другие сервисы
            ↕
          Внешние провайдеры
```

**MentraOS не является заменой прошивки Even G2.** Это программный стек на телефоне, самостоятельно взаимодействующий с очками. Один телефонный хост управляет соединением, которое могут совместно использовать несколько приложений Mentra.

Карта репозитория:

- [README.md](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/README.md#L82-L100) — актуальная модель исполнения.
- [mobile](https://github.com/Mentra-Community/MentraOS/tree/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile) — мобильное приложение.
- [mobile/modules/bluetooth-sdk](https://github.com/Mentra-Community/MentraOS/tree/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/bluetooth-sdk) — нативный слой очков.
- [mobile/modules/engine](https://github.com/Mentra-Community/MentraOS/tree/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/engine) — общая логика мобильного движка.
- [mobile/modules/crust](https://github.com/Mentra-Community/MentraOS/tree/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/crust) — среда исполнения и ограничения мини-приложений.
- [mobile/modules/miniapp](https://github.com/Mentra-Community/MentraOS/tree/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/miniapp) — **настоящие исходники SDK**, несмотря на наличие отдельного каталога `sdk`.
- [miniapps/captions](https://github.com/Mentra-Community/MentraOS/tree/c843f3d9a61d226932dd146a57bbd750bfb18d46/miniapps/captions) — исходники самих субтитров.
- [cloud-v2](https://github.com/Mentra-Community/MentraOS/tree/c843f3d9a61d226932dd146a57bbd750bfb18d46/cloud-v2) — серверная инфраструктура.

### 3. Ключевое изменение: старый облачный SDK больше не основная архитектура

Историческая модель Mentra/AugmentOS предполагала, что разработчик поднимает собственный сервер приложения, использует `@mentra/sdk` и подключается к облаку Mentra.

Актуальная документация прямо называет такие приложения legacy: [legacy-cloud-note.mdx](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mintlify-docs/snippets/legacy-cloud-note.mdx).

Новая модель:

- `@mentra/miniapp/background` — основной код приложения в отдельном JS-контексте телефона.
- `@mentra/miniapp/ui` и `@mentra/miniapp/react` — пользовательский интерфейс.
- Background живёт, пока мини-приложение включено; закрытие экранной части не должно останавливать обработку.
- Только background владеет аппаратной `session`.
- `miniapp.json` определяет точки входа, разрешения и требования к устройствам.
- `session.ui` обеспечивает обмен между фоновым кодом и UI.

Источники: [двухслойная архитектура](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mintlify-docs/app-devs/core-concepts/two-layer-architecture.mdx), [SDK README](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/sdk/README.md).

Это близко нашей задаче: можно отделить непрерывную обработку речи и обновление дисплея от жизненного цикла интерфейса настроек. Однако обещание background не отменяет ограничений Android/iOS на остановку самого хост-приложения.

### 4. Even G2: прямой BLE, а не зависимость от плагина Even Hub

Значимая для нас часть — нативная реализация G2:

- [Android G2.kt](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/bluetooth-sdk/android/src/main/java/com/mentra/bluetoothsdk/sgcs/G2.kt)
- [iOS G2.swift](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/bluetooth-sdk/ios/Source/sgcs/G2.swift)
- [Android G2Text.kt](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/bluetooth-sdk/android/src/main/java/com/mentra/bluetoothsdk/utils/G2Text.kt)
- [G2ConnectionRecovery.kt](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/bluetooth-sdk/android/src/main/java/com/mentra/bluetoothsdk/services/G2ConnectionRecovery.kt)

В Android-коде видны отдельные BLE-характеристики для записи команд, уведомлений, файлов и аудио, собственный код сериализации/десериализации Protobuf, формирование страниц и контейнеров, обработка переподключений.

Конкретные места:

- [G2.kt:54–61](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/bluetooth-sdk/android/src/main/java/com/mentra/bluetoothsdk/sgcs/G2.kt#L54-L61) — BLE GATT.
- [G2.kt:169–297](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/bluetooth-sdk/android/src/main/java/com/mentra/bluetoothsdk/sgcs/G2.kt#L169-L297) — Protobuf.
- [G2.kt:1587–1625](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/bluetooth-sdk/android/src/main/java/com/mentra/bluetoothsdk/sgcs/G2.kt#L1587-L1625) — дисплей 576×288, параметры контейнеров и передачи.
- [G2.kt:2174–2240](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/bluetooth-sdk/android/src/main/java/com/mentra/bluetoothsdk/sgcs/G2.kt#L2174-L2240) — обновление текста, ограничения геометрии, буферизация последнего состояния.
- [G2.kt:5336](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/bluetooth-sdk/android/src/main/java/com/mentra/bluetoothsdk/sgcs/G2.kt#L5336) — ожидаемый аудиопоток LC3, около 200 байт за блок, пять кадров по 40 байт. Это комментарий к реализации, не универсальная гарантия для любых прошивок.

**Значение для «Пара слов»:** существует публично доступная работающая по замыслу разработчиков альтернатива архитектуре «официальное приложение Even → наш плагин → Android». Можно изучать её для создания собственного Android-транспорта без плагина. Но это уже другой продуктовый риск: прямое сопряжение, конкуренция за BLE-соединение, обслуживание разных версий прошивки, восстановление после разрывов, аудиокодек, совместимость с официальным приложением.

Не подтверждено, что Mentra и Even Realities могут одновременно стабильно владеть одним G2. Нельзя обещать пользователю такой режим.

### 5. SDK: можно ли оставить наше распознавание?

Да, **на уровне публичных API предпосылки есть**.

Два независимых подхода:

| API                                   | Назначение                              |
| ------------------------------------- | --------------------------------------- |
| `session.mic.onAudioChunk()`          | Получение исходных аудиоблоков          |
| `session.mic.onVoiceActivity()`       | События активности речи                 |
| `session.transcription.on()`          | Получение готовой расшифровки           |
| `session.transcription.forLanguage()` | Подписка на указанный язык              |
| `session.transcription.configure()`   | Языковые подсказки, словарь, диаризация |
| `session.display.render()`            | Вывод сцены на дисплей                  |

Микрофонные подписки требуют `MICROPHONE`. Документация описывает передачу base64 PCM или LC3 в зависимости от режима телефона; `format` и `sampleRate` в интерфейсе могут отсутствовать.

Источники: [mic.md](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/sdk/docs/mic.md#L96-L116), [реализация mic.ts](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/miniapp/src/modules/mic.ts#L149-L159), [display.md](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/sdk/docs/display.md).

Наш существующий клиент работает через `ws://127.0.0.1:17834/`. В Android-реализации Mentra проверка политики WebSocket разрешает `ws`, `wss`, `http`, `https` и не вводит на этом уровне запрета на loopback:

- [MiniappNetworkPolicy.kt](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/crust/android/src/main/java/com/mentra/crust/jsc/MiniappNetworkPolicy.kt)
- [MiniappNetworkPolicyTest.kt](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/crust/android/src/test/java/com/mentra/crust/jsc/MiniappNetworkPolicyTest.kt)

Поэтому **наиболее дешёвый эксперимент** — сделать второй адаптер к существующему Android-серверу:

```text
G2 → Mentra App → мини-приложение «Пара слов»
                         ↕ localhost WebSocket
                  Наше Android-приложение
```

На реальном устройстве нужно проверить Android cleartext policy, доступность localhost в production-сборке, формат аудио именно G2, задержки JS/base64, сворачивание и восстановление соединения. Чтение политики схем URL ещё не доказывает работоспособность всего маршрута.

### 6. Главная конкурентная находка: русский офлайн уже реализован

В стабильном `mentra-v3.5.0` присутствует:

[STTModelManager.ts:163–194, стабильный SHA](https://github.com/Mentra-Community/MentraOS/blob/fb19e5d4d24e7be960868d845c2da05563e3b305/mobile/modules/engine/src/services/STTModelManager.ts#L163-L194).

Модель:

- Язык `ru`, локаль `ru-RU`.
- Название `vosk-model-small-streaming-ru-0.54`.
- Архитектура streaming Zipformer2, формат ONNX.
- Encoder и joiner INT8; decoder обычной точности.
- Загрузка отдельных файлов с проверкой SHA-256.
- Привязка к конкретной ревизии модели [`e18123ee13f694036a1eea82eb43f9895387cb59`](https://huggingface.co/alphacep/vosk-model-small-streaming-ru/tree/e18123ee13f694036a1eea82eb43f9895387cb59).
- В метаданных исходной модели [AlphaCep](https://huggingface.co/alphacep/vosk-model-small-streaming-ru) указана Apache-2.0.

Несмотря на название Vosk, это **не просто прежний классический Vosk/Kaldi API**. В Mentra присутствует нативный Sherpa-ONNX:

- [Android SherpaOnnxTranscriber.kt](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/bluetooth-sdk/android/src/main/java/com/mentra/bluetoothsdk/stt/SherpaOnnxTranscriber.kt)
- [iOS SherpaOnnxTranscriber.swift](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/bluetooth-sdk/ios/Source/stt/SherpaOnnxTranscriber.swift).

Механизм выбора источника:

| Режим         | Реальное поведение                                     |
| ------------- | ------------------------------------------------------ |
| `preferCloud` | По умолчанию облако; локально при недоступности облака |
| `preferLocal` | Локально при подходящей модели, иначе облако           |
| `localOnly`   | Только локально, без облачного STT для этой подписки   |

Стабильный источник: [TranscriptionRouting.ts](https://github.com/Mentra-Community/MentraOS/blob/fb19e5d4d24e7be960868d845c2da05563e3b305/mobile/modules/engine/src/services/TranscriptionRouting.ts#L1-L37).

Особенно интересна инженерная деталь: при плановом переключении источника Mentra ожидает паузу, завершает накопленные локальные результаты и использует позицию аудио потока для разделения старых и новых реплик. При вынужденном переключении облако может продолжить от последнего завершённого локального результата. Это полезный образец борьбы с повторами и потерями слов при смене движка.

**Но в самих Captions офлайн не включён по умолчанию.** `useOfflineStt: false`; при включении используется именно `processing: "localOnly"`.

- [CaptionsController.ts — значения по умолчанию](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/miniapps/captions/src/background/controllers/CaptionsController.ts#L73-L87).
- [CaptionsController.ts — выбор обработки](https://github.com/Mentra-Community/MentraOS/blob/fb19e5d4d24e7be960868d845c2da05563e3b305/miniapps/captions/src/background/controllers/CaptionsController.ts#L445-L475).
- [OfflineSpeechModelService.ts](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/engine/src/services/OfflineSpeechModelService.ts#L119-L177) — выбор и загрузка модели по языку пользователя.
- [transcription.ts](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/miniapp/src/modules/transcription.ts#L47-L69) — `localOnly` действует на конкретную подписку, другие подписчики могут запрашивать облако.

Последнее принципиально для приватности. Присутствие `localOnly` не означает, что весь хост Mentra отключён от сети или что другая одновременно работающая мини-программа не получает аудио.

### 7. Облако и протоколы

Cloud V2 — Bun/TypeScript, Hono, WebSocket, MongoDB/Mongoose, Redis, JWT. Текущий код разделён на `core`, `runtime`, `cloud-client`, `protocol`, `proxy`, `auth` и вспомогательные пакеты.

[Cloud V2 README](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/cloud-v2/README.md).

- **Core** — постоянные учётные записи, сессии обновления, ключи подписи, выдача токенов Runtime и мини-приложений.
- **Runtime** — подключение устройств и realtime-сервисы.
- **Cloud Client** — библиотека, интегрированная в мобильный Engine.
- **Аудио** — телефон объявляет `lc3`, 16 кГц, настраиваемую длину кадра. Управление и сообщения проходят через WebSocket; аудио может передаваться зашифрованными UDP-кадрами.
- Пока UDP не подтверждён или маршрут перестал работать, предусмотрена передача аудио по уже открытому WebSocket.
- В реализации присутствует адаптер внешнего STT-провайдера Soniox.

Первичные источники:

- [CloudClientService.ts:655–670](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/engine/src/services/CloudClientService.ts#L655-L670).
- [runtime.ts:419–440](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/cloud-v2/packages/cloud-client/src/modules/runtime/runtime.ts#L419-L440) и [контроль доступности UDP](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/cloud-v2/packages/cloud-client/src/modules/runtime/runtime.ts#L585-L625).
- [audio-udp.ts](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/cloud-v2/packages/cloud-client/src/modules/runtime/audio-udp.ts).
- [Контракт аудиопротокола](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/cloud-v2/packages/protocol/src/audio.ts).
- [Soniox provider](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/cloud-v2/packages/runtime/src/services/audio/providers/soniox.ts).

Наличие Soniox в коде не доказывает, что именно он обслуживает каждую production-сессию и каждый язык. Нельзя также на основании транспортного шифрования утверждать сквозное шифрование речи до пользователя: серверному STT необходимо обрабатывать аудио.

### 8. Self-hosting: три разных уровня, которые нельзя смешивать

**А. Разместить свою мини-программу — относительно легко.**

Публикуется папка на собственном сайте: ZIP с приложением, манифест `miniapp.json`, URL, SHA-256 и при необходимости список версий. Телефон загружает код и запускает его локально. Постоянно работающий собственный backend для обычной мини-программы не обязателен.

Описаны LAN-разработка, установка локальной сборки и публикация в каталоге. Для каталога Mentra есть проверка первоначального листинга; документация отличает её от публикации новых сборок.

Источники: [distribution.mdx](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mintlify-docs/app-devs/getting-started/distribution.mdx), [publish.mdx](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mintlify-docs/app-devs/getting-started/publish.mdx).

**Б. Использовать собственный STT — возможно без развёртывания облака Mentra.**

Можно получать сырой звук через SDK и обрабатывать в отдельном приложении на том же телефоне. Это наиболее интересный нам вариант, но интеграция с нашим WebSocket пока гипотеза, не аппаратный тест.

**В. Полностью разместить инфраструктуру Mentra — предусмотрено серьёзнее, чем следует из маркетинга, но не одной командой.**

Есть подробный [Mentra Private Deployment contract](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/cloud-v2/deploy/private-deployment.md).

Документ описывает:

- публичный OCI-образ `ghcr.io/mentra-community/mentra-cloud`;
- два процесса из одного образа — Core и Runtime;
- целевую архитектуру `linux/amd64`;
- внешнюю MongoDB, управление ключами, секретами и удостоверениями;
- разделение полномочий Core/Runtime;
- конфигурацию доступных сервисов, аудио, камер, карт, TTS;
- deployment manifest, который сообщает мобильному приложению адреса сервисов, параметры входа, доступные приложения, очки, функции и телеметрию;
- проверку развёртывания, обновление и откат;
- [пример Compose](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/cloud-v2/deploy/private-deployment.md#L329-L384).

При этом стандартный `bun run dev` в Cloud V2 требует Doppler CLI с доступом к проекту Mentra. Это существенное отличие между опубликованным кодом, внутренним workflow разработчиков и самостоятельным внешним развёртыванием.

**Вывод:** self-hosting документирован, но я не разворачивал образ, не проверял доступность конкретных digest и не подтверждаю полную автономность пользовательского мобильного клиента без регистрации или внешних сервисов. Самостоятельное размещение Runtime также не превращает платного внешнего STT-провайдера в локальную модель.

### 9. Лицензия

Корневая лицензия — [Apache License 2.0](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/LICENSE). Та же лицензия указана у [Bluetooth SDK](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/bluetooth-sdk/package.json), [Engine](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/engine/package.json) и [Miniapp SDK](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mobile/modules/miniapp/package.json).

Для нашего проекта это означает, что допускаются изучение, модификация, коммерческое использование и распространение производного кода без общего обязательства открыть весь собственный код. При распространении заимствований необходимо соблюдать условия Apache-2.0: приложить лицензию, сохранить применимые уведомления и обозначить изменённые файлы, учитывать NOTICE при его наличии.

Ограничения:

- Лицензия Mentra не предоставляет автоматически права на бренды и товарные знаки.
- Она не подменяет лицензии зависимостей, нативных библиотек, моделей и иных поставляемых компонентов.
- Не даёт договорных гарантий со стороны Even Realities относительно стороннего BLE-клиента.
- Не означает бесплатность хостинга или внешних провайдеров.

Для зависимостей есть отдельный [реестр сторонних лицензий](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/mintlify-docs/third-party-licenses.mdx).

### 10. Противоречия и границы достоверности

| Заявление                                                                          | Что подтверждается                                                                                                                                                                                                                               |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [Страница Captions](https://mentraglass.com/captions): 60+ языков, работает офлайн | Офлайн реализован, русский пакет есть. Нет основания утверждать, что все 60+ языков доступны офлайн с одинаковыми функциями.                                                                                                                     |
| «Works offline»                                                                    | Верно для локального режима после получения модели. По умолчанию в коде Captions офлайн выключен.                                                                                                                                                |
| Перечень моделей на сайте                                                          | [README проекта](https://github.com/Mentra-Community/MentraOS/blob/c843f3d9a61d226932dd146a57bbd750bfb18d46/README.md#L38-L64) сообщает, что официальная поддержка G1, Vuzix Z100 и Mach1 прекращена. Код остался. G2 официально поддерживается. |
| SDK-документация называет transcription облачной функцией                          | Более новый исходный код поддерживает три режима, включая `localOnly`. Приоритет у кода и проверенного стабильного тега.                                                                                                                         |
| Cloud V2 README описывает `packages/audio`                                         | В исследованном дереве соответствующая реализация находится под `packages/runtime`. README частично устарел.                                                                                                                                     |
| «No subscription»                                                                  | Это обещание продуктовой страницы, не гарантия бессрочного бесплатного API, собственного сервера или отсутствия лимитов.                                                                                                                         |
| Открытость компонентов                                                             | Основные слои опубликованы. Из этого не следует доступность всех производственных конфигураций, экземпляров внешних сервисов и административной инфраструктуры.                                                                                  |

Не проверены вживую качество русской речи, WER, задержки, расход батареи, качество диаризации на русском, устойчивость при выключенном экране и фактическая совместимость с версиями прошивок G2.

### 11. Рекомендации непосредственно для «Пара слов»

**Приоритет 1 — сравнить русский офлайн на одинаковом материале.** Уже нельзя уверенно позиционировать нас через «у конкурентов нет русского офлайн». Сравнивать следует время до первого слова, задержку стабилизации текста, потерю окончаний, имена и числа, шум, нескольких собеседников, батарею и читаемость кириллицы. Зафиксировать модель Mentra по указанной ревизии, чтобы тест можно было повторить независимо.

**Приоритет 2 — сохранить наш основной путь через Even Hub.** Не заменять работающий клиент только ради новой платформы. Сделать изолированный прототип адаптера Mentra → localhost → «Пара слов» и оценить, даёт ли он преимущества по непрерывности работы и удобству запуска.

**Приоритет 3 — заимствовать инженерные идеи, а не всю систему.** Особенно ценны: единственный владелец микрофона, разделение UI и длительной сессии, явный `localOnly`, статус готовности модели, защита от дублей на границе распознавателей, буфер последнего состояния экрана при восстановлении соединения.

**Приоритет 4 — исследовать прямую Android-интеграцию G2 как отдельный продуктовый эксперимент.** У нас есть открытые исходники нативного транспорта с разрешительной лицензией. Если самостоятельный клиент окажется устойчив, он теоретически убирает целый промежуточный слой из текущего маршрута. Но поддержка BLE и прошивок может стоить существенно дороже, чем сам плагин.

**Мой итог:** наиболее сильная дифференциация «Пара слов» относительно Mentra — не просто наличие распознавания, а доказуемый режим работы без облачного STT, русскоязычная настройка и оптимизация, читаемость и стабильность отображения на G2, предсказуемая задержка и отсутствие необходимости менять привычную экосистему пользователя.
