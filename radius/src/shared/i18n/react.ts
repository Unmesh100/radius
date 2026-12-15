import { I18nextProvider, initReactI18next, Trans, useTranslation } from 'react-i18next'

import { i18n } from './i18n'

let reactBound = false

export function initRadiusReactI18n(): void {
  if (reactBound) return
  reactBound = true
  i18n.use(initReactI18next)
  initReactI18next.init(i18n)
}

export { I18nextProvider, Trans, useTranslation }
