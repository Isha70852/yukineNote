import zhHant from './locales/zh-Hant.json'
import zhHans from './locales/zh-Hans.json'
import en from './locales/en.json'
import ja from './locales/ja.json'

export type LocaleCode = 'zh-Hant' | 'zh-Hans' | 'en' | 'ja'
type Messages = Record<string, string>
type Variables = Record<string, string | number>

const messages: Record<LocaleCode, Messages> = { 'zh-Hant': zhHant, 'zh-Hans': zhHans, en, ja }
const supportedLocales = new Set<LocaleCode>(['zh-Hant', 'zh-Hans', 'en', 'ja'])
const localeListeners = new Set<() => void>()
const textSources = new Map<Text, string>()
const attributeSources = new Map<Element, Map<string, string>>()
const translatedAttributes = ['title', 'aria-label', 'placeholder', 'alt']

function initialLocale(): LocaleCode {
  const stored = localStorage.getItem('interface-language') as LocaleCode | null
  if (stored && supportedLocales.has(stored)) return stored
  return 'zh-Hant'
}

let currentLocale: LocaleCode = initialLocale()

function captureStaticSources(): void {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node) {
    const text = node as Text
    const parent = text.parentElement
    if (parent && !['SCRIPT', 'STYLE', 'CODE'].includes(parent.tagName) && text.data.trim()) {
      textSources.set(text, text.data)
    }
    node = walker.nextNode()
  }
  document.querySelectorAll('*').forEach((element) => {
    const sources = new Map<string, string>()
    translatedAttributes.forEach((name) => {
      const value = element.getAttribute(name)
      if (value) sources.set(name, value)
    })
    if (sources.size) attributeSources.set(element, sources)
  })
}

function preserveWhitespace(source: string, translated: string): string {
  const leading = source.match(/^\s*/)?.[0] ?? ''
  const trailing = source.match(/\s*$/)?.[0] ?? ''
  return `${leading}${translated}${trailing}`
}

export function t(key: string, variables: Variables = {}): string {
  const template = messages[currentLocale][key] ?? messages['zh-Hant'][key] ?? key
  return template.replace(/\{(\w+)\}/g, (_, name: string) => String(variables[name] ?? `{${name}}`))
}

export function locale(): LocaleCode {
  return currentLocale
}

export function applyLocale(nextLocale: LocaleCode, persist = true): void {
  currentLocale = supportedLocales.has(nextLocale) ? nextLocale : 'zh-Hant'
  if (persist) localStorage.setItem('interface-language', currentLocale)
  document.documentElement.lang = currentLocale
  document.title = t('雪音筆記')
  textSources.forEach((source, node) => {
    const trimmed = source.trim()
    node.data = preserveWhitespace(source, t(trimmed))
  })
  attributeSources.forEach((sources, element) => {
    sources.forEach((source, name) => element.setAttribute(name, t(source)))
  })
  localeListeners.forEach((listener) => listener())
}

export function onLocaleChanged(listener: () => void): () => void {
  localeListeners.add(listener)
  return () => localeListeners.delete(listener)
}

captureStaticSources()
