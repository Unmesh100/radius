import type { RadiusEnCatalog } from './en'

export type TranslationCatalogShape<T> = {
  readonly [K in keyof T]?: T[K] extends string
    ? string
    : T[K] extends Record<string, unknown>
      ? TranslationCatalogShape<T[K]>
      : never
}

export const zhCN: TranslationCatalogShape<RadiusEnCatalog> = {
  settings: {
    general: {
      language: '语言',
      languageEnglish: 'English',
      languageChineseSimplified: '简体中文',
      languageSystem: '跟随系统',
    },
  },
}
