import type { ZodError } from "zod";

type Issue = ZodError["issues"][number];

/** The names under which the forms of the data manager show the fields of a request. */
const FIELD_LABELS: Record<string, string> = {
  name: "Название", nameRu: "Название RU", nameBe: "Название BE", nameEn: "Название EN", nameZh: "Название ZH",
  description: "Описание", descriptionRu: "Описание RU", descriptionBe: "Описание BE",
  descriptionEn: "Описание EN", descriptionZh: "Описание ZH",
  category: "Основная категория", sourceCategory: "Категория источника",
  themeTags: "Тематические коллекции", aliases: "Другие названия", unescoStatus: "Статус ЮНЕСКО",
  protectedAreaTags: "Охраняемая территория", localeFallbacks: "Fallback языков", alesyaEnabled: "Использовать карточку в Алесе",
  city: "Город / населённый пункт", region: "Область", address: "Адрес", lat: "Широта", lng: "Долгота",
  geocodingSource: "Источник координат",
  rating: "Рейтинг из 5", ratingSourceUrl: "Ссылка на источник рейтинга", ratingScale: "Шкала рейтинга",
  ratingCount: "Число оценок", ratingVerifiedAt: "Дата проверки рейтинга",
  price: "Цена", entryFee: "Вход, BYN", entryFeeUsd: "Вход, USD", entryFeeEur: "Вход, EUR", entryFeeCny: "Вход, CNY",
  entryFeeSourceUrl: "Ссылка на источник цены", entryFeeSourceReference: "Источник цены", entryFeeVerifiedAt: "Дата проверки цены",
  duration: "Время посещения", durationMinutes: "Время посещения, от", durationMaxMinutes: "Время посещения, до",
  durationSource: "Источник времени посещения", durationVerifiedAt: "Дата проверки времени посещения",
  workingHours: "Часы работы", workingHoursSourceUrl: "Ссылка на источник часов работы",
  workingHoursSourceReference: "Источник часов работы", workingHoursVerifiedAt: "Дата проверки часов работы",
  sourceUrl: "Ссылка на источник", sourceReference: "Источник", sourceFetchedAt: "Дата получения данных",
  sourceVerifiedAt: "Дата проверки источника", lastVerifiedAt: "Дата последней проверки", staleAfter: "Данные актуальны до",
  photoSourceUrl: "Ссылка на источник фото", photoAttribution: "Автор фото", photoLicenseCode: "Лицензия фото",
  photoLicenseUrl: "Ссылка на лицензию фото", photoVerifiedAt: "Дата проверки фото",
  contentStatus: "Статус публикации", isActive: "Показывать на сайте",
  tag: "Тег", title: "Заголовок", summary: "Краткое описание", image: "Изображение",
  position: "Порядок показа", isPublished: "Показывать новость",
  startDate: "Дата начала", endDate: "Дата окончания", totalBudget: "Бюджет", currency: "Валюта", workspaceMode: "Тип поездки",
  isVerified: "Email подтверждён", status: "Статус",
};

const written = (message: string) => /[а-яё]/i.test(message);

function limit(value: unknown): string {
  return typeof value === "number" ? value.toLocaleString("ru-RU") : String(value);
}

function reason(issue: Issue): string {
  if (written(issue.message)) return issue.message;
  switch (issue.code) {
    case "too_small":
      if (issue.origin === "string") return Number(issue.minimum) <= 1 ? "заполните поле" : `не короче ${limit(issue.minimum)} символов`;
      if (issue.origin === "array") return `не меньше ${limit(issue.minimum)} значений`;
      return issue.inclusive === false ? `больше ${limit(issue.minimum)}` : `не меньше ${limit(issue.minimum)}`;
    case "too_big":
      if (issue.origin === "string") return `не длиннее ${limit(issue.maximum)} символов`;
      if (issue.origin === "array") return `не больше ${limit(issue.maximum)} значений`;
      return issue.inclusive === false ? `меньше ${limit(issue.maximum)}` : `не больше ${limit(issue.maximum)}`;
    case "invalid_type":
      if (issue.expected === "number") return "укажите число";
      return issue.expected === "string" ? "заполните поле" : "некорректное значение";
    case "invalid_value": return "выберите значение из списка";
    case "invalid_union": {
      const own = issue.errors.flat().find((nested) => written(nested.message));
      return own ? own.message : "некорректное значение";
    }
    default: return "некорректное значение";
  }
}

function describe(issue: Issue, labels: Record<string, string>): string {
  const key = issue.path[0];
  const text = reason(issue);
  if (key === undefined) return written(issue.message) ? text : "Некорректные данные";
  const label = labels[String(key)] ?? FIELD_LABELS[String(key)] ?? String(key);
  // Some rules name their field themselves.
  return text.startsWith(label) ? text : `${label}: ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

/** The first problems of a form in words that name the field, as it is called on the screen. */
export function validationMessage(error: ZodError, labels: Record<string, string> = {}): string {
  const messages = [...new Set(error.issues.map((issue) => describe(issue, labels)))];
  return messages.slice(0, 3).join(". ") || "Некорректные данные";
}
