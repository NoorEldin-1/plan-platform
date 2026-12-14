# Self-hosted fonts

Vendored so production images build without reaching fonts.googleapis.com. Loaded in `../layout.tsx` with `next/font/local`.

| File                                                       | Family                               | Source                                    | License                                     |
| ---------------------------------------------------------- | ------------------------------------ | ----------------------------------------- | ------------------------------------------- |
| inter-latin-wght-normal.woff2                              | Inter (variable, latin)              | @fontsource-variable/inter 5.3.2          | SIL OFL 1.1 (LICENSE-Inter.txt)             |
| ibm-plex-sans-arabic-arabic-{400,500,600,700}-normal.woff2 | IBM Plex Sans Arabic (arabic script) | @fontsource/ibm-plex-sans-arabic 5.3.1    | SIL OFL 1.1 (LICENSE-IBMPlexSansArabic.txt) |
| jetbrains-mono-latin-wght-normal.woff2                     | JetBrains Mono (variable, latin)     | @fontsource-variable/jetbrains-mono 5.3.1 | SIL OFL 1.1 (LICENSE-JetBrainsMono.txt)     |

Latin text is set in Inter; Arabic glyphs fall through to IBM Plex Sans Arabic (see `--font` in `packages/ui/src/styles/tokens.css`). Only the regular weight of Inter and Plex is preloaded; Plex 500-700 and JetBrains Mono load on first use.
