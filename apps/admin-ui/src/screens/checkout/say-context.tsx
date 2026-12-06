import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { checkoutText, type Say } from './i18n'

const SayContext = createContext<{ language: string; say: Say }>({ language: 'en', say: checkoutText('en') })

/** The checkout's text in the page's language, for everything below */
export function SayProvider({ language, children }: { language: string; children: ReactNode }) {
  const value = useMemo(() => ({ language, say: checkoutText(language) }), [language])
  // Screen readers and the browser's translate offer follow the page's language
  useEffect(() => {
    document.documentElement.lang = language
  }, [language])
  return <SayContext.Provider value={value}>{children}</SayContext.Provider>
}

export const useSay = () => useContext(SayContext)
