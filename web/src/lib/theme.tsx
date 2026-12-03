import { createContext, useContext, useEffect, useState, useCallback, useRef, type ReactNode } from 'react';

type Theme = 'light' | 'dark';

interface ThemeContextValue {
  theme: Theme;
  toggle: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({ theme: 'light', toggle: () => {} });

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      const stored = localStorage.getItem('bilistudy-theme');
      if (stored === 'dark' || stored === 'light') return stored;
    } catch {}
    // Respect OS preference if no stored choice
    if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) return 'dark';
    return 'light';
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try { localStorage.setItem('bilistudy-theme', theme); } catch {}
  }, [theme]);

  const xfadeTimer = useRef<number | undefined>(undefined);

  const toggle = useCallback(() => {
    const root = document.documentElement;
    root.classList.add('theme-xfade');
    window.clearTimeout(xfadeTimer.current);
    xfadeTimer.current = window.setTimeout(() => root.classList.remove('theme-xfade'), 500);
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  useEffect(() => () => window.clearTimeout(xfadeTimer.current), []);

  return (
    <ThemeContext.Provider value={{ theme, toggle }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
