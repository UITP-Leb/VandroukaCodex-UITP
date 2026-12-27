"use client";

import dynamic from "next/dynamic";
import type { ComponentProps } from "react";
import type Picker from "@emoji-mart/react";
import type { AppLocale } from "@/i18n/locales";

export type EmojiPickerClientProps = Omit<ComponentProps<typeof Picker>, "data" | "i18n" | "locale"> & {
  locale: AppLocale;
};

// Without its texts the picker asks a foreign server for them and stays empty when that one does not answer.
const PICKER_TEXTS: Record<AppLocale, () => Promise<{ default: unknown }>> = {
  ru: () => import("@emoji-mart/data/i18n/ru.json"),
  en: () => import("@emoji-mart/data/i18n/en.json"),
  be: () => import("@emoji-mart/data/i18n/be.json"),
  zh: () => import("@emoji-mart/data/i18n/zh.json"),
};

const EmojiPickerInner = dynamic(
  () =>
    Promise.all([import("@emoji-mart/react"), import("@emoji-mart/data")]).then(
      ([{ default: PickerComponent }, { default: data }]) =>
        function EmojiPickerWithData(props: EmojiPickerClientProps) {
          const loadTexts = () => PICKER_TEXTS[props.locale]().then((texts) => texts.default);
          return <PickerComponent data={data} i18n={loadTexts} {...props} />;
        }
    ),
  { ssr: false }
);

export function EmojiPickerClient(props: EmojiPickerClientProps) {
  return <EmojiPickerInner {...props} />;
}
