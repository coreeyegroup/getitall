/**
 * Light, dark or system colours for the console, remembered on this device.
 *
 * Why it exists: staff work long hours and on phones at night; the owner asked for light, dark and "follow my device".
 * Purpose: `THEME_SCRIPT` (runs in <head> before the page paints, so a dark choice never flashes white) and
 *   `ThemeSwitch` (a three-way control that stores the choice and sets html[data-theme]). globals.css holds the colours.
 * Must never: send the choice to the server or read anything else from storage; break when storage is blocked
 *   (private windows): the console then simply follows the device.
 * Dependencies: react. Consumers: app/layout.tsx (script), lib/shell.tsx (account menu), app/login/page.tsx.
 */
'use client';
import { useEffect, useState } from 'react';

export type Theme = 'light' | 'dark' | 'system';
const KEY = 'getitall.theme';

/** Inline in <head>: applies a stored light or dark choice before first paint ("system" needs nothing: CSS follows the device). */
export const THEME_SCRIPT = `try{var t=localStorage.getItem('${KEY}');if(t==='light'||t==='dark')document.documentElement.setAttribute('data-theme',t)}catch(e){}`;

function read(): Theme {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

export function applyTheme(theme: Theme) {
  try {
    if (theme === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, theme);
  } catch { /* storage blocked: the choice lasts for this page only */ }
  if (theme === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme);
}

export function ThemeSwitch() {
  const [theme, setTheme] = useState<Theme>('system');
  useEffect(() => { setTheme(read()); }, []);
  const choose = (next: Theme) => { applyTheme(next); setTheme(next); };
  const options: Array<[Theme, string]> = [['light', 'Light'], ['dark', 'Dark'], ['system', 'System']];
  return (
    <div className="segmented" role="group" aria-label="Theme">
      {options.map(([value, label]) => (
        <button key={value} type="button" aria-pressed={theme === value} onClick={() => choose(value)}>{label}</button>
      ))}
    </div>
  );
}
