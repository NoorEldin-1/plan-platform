import 'server-only';
import { cookies } from 'next/headers';
import { COOKIES, isSidebarState, isTheme, type SidebarState, type Theme } from './prefs';

/** Reads persisted UI preferences on the server so the first paint already has the right theme/sidebar (no flash). */
export async function getServerPrefs(): Promise<{ theme: Theme; sidebar: SidebarState }> {
  const store = await cookies();
  const theme = store.get(COOKIES.theme)?.value;
  const sidebar = store.get(COOKIES.sidebar)?.value;
  return {
    theme: isTheme(theme) ? theme : 'light',
    sidebar: isSidebarState(sidebar) ? sidebar : 'expanded',
  };
}
