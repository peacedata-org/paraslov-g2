# G2 audio: `direction` and `speakerRole` (measured 2026-12-17)

Hardware: Even G2 + Even app on OnePlus, SDK 0.0.16. Local recordings are excluded from Git.
(local only, gitignored). Recorder: menu «Запись G2 + метки», `src/lab/recorder.ts`, server side in `scripts/serve.ts`.

## Audio stream

- PCM S16LE mono, 16 kHz, 800 samples (50 ms) per `audioEvent`, ~21 events/s.
- `direction` and `speakerRole` are per event (per 50 ms).

## `direction` = angle in degrees, −90…+90

Officially only "raw signed int16 direction tag, unit undocumented". Measured:

| Source position | Typical values    |
| --------------- | ----------------- |
| silence         | 0, −8             |
| wearer (self)   | −8, 0             |
| front           | −8, 0, −17        |
| **left**        | **+37, +49**, +27 |
| **right**       | **−66, −90**, −49 |
| behind          | −8, −17 (≈ front) |

- **Positive = left, negative = right, 0 = straight ahead.**
- **Front and back are indistinguishable** (two-mic array: same delay for mirrored positions).
- Only 15 values occur: 0, ±8, ±17, ±27, ±37, ±49, ±66, ±90.
  They match `degrees(asin(k / 6.6))` for integer k = −7…7 (|ratio| clamped to 1).
  Interpretation: the glasses measure the arrival-time difference between left and right mics in whole
  samples (k samples at 16 kHz) and convert it to an angle. 6.6 samples ≈ 6.6 × 343 m/s / 16000 ≈ 14 cm mic spacing.
  So the resolution is coarse near ±90° and finer near 0°.
- Angle is relative to the head: turning the head changes it. A speaker's position must be tracked
  relative to head motion (IMU is available via SDK `IMU_Report_Data`) or smoothed over time.

## `speakerRole`

- Wearer speaking: ~70 % of events `self`, rest `other`. Other person: ~99 % `other`.
- Usable as a strong hint for "dictation only" mode (self + direction ≈ 0), not as ground truth.

## Levels

- Wearer's own voice occasionally clips (peak 0 dBFS); other speakers never clipped at ~1 m.

## IMU (measured 2026-12-17)

`IMU_Report_Data {x,y,z}` behaves like an accelerometer (gravity in g, ≈ ±1): Y = roll (−1 left tilt, +1 right),
X = pitch (−1 head down, +1 up), Z ≈ vertical. Yaw is not observable, so head-turn front/back disambiguation
is not possible with the SDK IMU.

## IMU-веса для направления

Направление включает аудио и IMU одним тапом; оба отключаются вместе. P100 выбран как самая быстрая протокольная настройка SDK, но фактическая частота на устройстве не измерена и SDK не обещает единицы времени. При ≥6 отсчётах/с ходьба предполагается по дисперсии ускорения и переходам через среднее на частоте 1,5–2,5 Гц за ≥2 с. При меньшей частоте ритм может алиасироваться: используется только устойчивая дисперсия, поэтому это ненадёжный признак, требующий проверки на устройстве.

Вес аудиокадра умножается на вес движения (неподвижно 1, движение 0,5, ходьба 0,6) и наклона (1 до 10°, линейно до 0,4 при 40°, далее 0,4). При ходьбе порог речи повышается на 4 дБ. Если данные IMU устарели, вес 1 и дополнительный порог 0; статус показывает отсутствие данных. Это оценка надёжности, не определение поворота головы и не различение переда/зада.
