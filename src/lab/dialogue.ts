import type { Caption } from "./captions";

// One word per 400 ms (2.5 words/s), followed by 1.2 s between turns.
export const FRAME_MS = 400;
export const PAUSE_FRAMES = 3;
export const utterances = [
  ["Анна", "Всем привет!"],
  [
    "Сергей",
    "Сегодня после работы предлагаю встретиться у старого книжного магазина, посмотреть новые книги про путешествия и потом спокойно обсудить наши планы на выходные за чашкой горячего чая.",
  ],
  ["Мария", "Отличная идея."],
  [
    "Анна",
    "Тогда давайте договоримся на половину шестого, чтобы никто не торопился. Я сначала закончу небольшое дело и на всякий случай возьму зонт и надену непромокаемую куртку, потому что вечером обещали дождь.",
  ],
  ["Сергей", "Мне подходит!"],
  ["Мария", "Возможно, прогноз изменился, я не уверена насчёт времени дождя.", true],
  ["Анна", "На всякий случай возьму зонт и надену непромокаемую куртку."],
  ["Сергей", "А после магазина можем зайти в кафе на соседней улице."],
  ["Мария", "Там ещё подают тот самый замечательный горячий шоколад?"],
  ["Анна", "Да, и у них появились новые десерты с лесными ягодами."],
  ["Сергей", "Кажется, мы одновременно решили попробовать именно этот десерт!", false, true],
  ["Мария", "Тогда до встречи, напишите мне если планы вдруг изменятся."],
  ["Анна", "Обязательно напишем, а пока всем хорошего продолжения дня."],
] as const;

export const dialogue: Caption[][] = [];
// Parallel metadata identifies the active turn without changing the bridge snapshot contract.
export const dialogueTurns: number[] = [];
const finished: Caption[] = [];
for (const [i, [speakerName, sentence, uncertain, overlap]] of utterances.entries()) {
  const words = sentence.split(" ");
  for (let count = 1; count <= words.length; count++) {
    const row: Caption = {
      speakerName,
      direction: speakerName === "Анна" ? 37 : speakerName === "Сергей" ? -66 : 0,
      text: words.slice(0, count).join(" "),
      isFinal: count === words.length,
      uncertain: !!uncertain,
      overlap: !!overlap,
      speakerChange: false,
    };
    const frame = [...finished.slice(-2), row];
    dialogue.push(frame);
    dialogueTurns.push(i);
    if (row.isFinal) {
      finished.push(row);
      for (let pause = 0; pause < PAUSE_FRAMES; pause++) {
        dialogue.push(frame);
        dialogueTurns.push(i);
      }
    }
  }
}
