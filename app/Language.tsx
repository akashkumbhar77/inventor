import { createContext, useContext } from "react";
import type { DemoLocale } from "../src/demo/locale.js";

export const LanguageContext = createContext<DemoLocale>("en");

export function useLanguage() {
  const locale = useContext(LanguageContext);
  return {
    locale,
    t: (english: string, marathi: string) => locale === "mr" ? marathi : english,
  };
}