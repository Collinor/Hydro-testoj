import type * as Monaco from 'monaco-editor/editor';
import editorThemes from 'monaco-themes/themes/themelist.json';
import monacoBindings from './monaco-colors.json';
import configuration from './themes.json';

declare const UiContext: { cdn_prefix: string };

export type ThemeName = 'light' | 'dark';
export interface ThemeGroup {
  colors: Record<string, string>;
  syntax: Record<string, string>;
  material: { blur: number, saturation: number };
}
export const themes: Record<ThemeName, ThemeGroup> = {
  light: { ...configuration.light, colors: { ...configuration.light.colors, ...configuration.previewPointColors } },
  dark: { ...configuration.dark, colors: { ...configuration.dark.colors, ...configuration.previewPointColors } },
};
export const themeStorageKey = 'copylc-ui/theme';
export const editorThemeStorageKey = 'copylc-ui/editor-theme';
export const editorTransparencyStorageKey = 'copylc-ui/editor-transparent-background';
export const componentSurfaceOpacityStorageKey = 'copylc-ui/component-background-opacity';
export const componentSurfaceOpacityChangeEvent = 'copylc-component-surface-opacity-change';
export type EditorThemeName = ThemeName | keyof typeof editorThemes;
export { editorThemes };
let editorPreference: EditorThemeName | null | undefined;
let transparentPreference: boolean | undefined;
let componentSurfaceOpacityPreference: number | undefined;
const editorDefinitions = new Map<EditorThemeName, Promise<Monaco.editor.IStandaloneThemeData>>();
const fullFrostThreshold = 0.5;
const tintStart = 0.1;
const tintAccelerationStart = 0.3;
const tintAccelerationEnd = 0.7;
const initialTintRate = 0.25;
const selectionAlphaFloor = 0.75;
const cardAlphaFloor = 0.3;

export function isTheme(value: unknown): value is ThemeName {
  return value === 'light' || value === 'dark';
}

export function isEditorTheme(value: unknown): value is EditorThemeName {
  return isTheme(value) || (typeof value === 'string' && Object.hasOwn(editorThemes, value));
}

export function readTheme(): ThemeName | null {
  try {
    const saved = localStorage.getItem(themeStorageKey);
    return isTheme(saved) ? saved : null;
  } catch {
    return null;
  }
}

export function systemTheme(): ThemeName {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function currentTheme(): ThemeName {
  return document.documentElement.classList.contains('theme--dark') ? 'dark' : 'light';
}

function clampComponentSurfaceOpacity(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.7;
}

function componentTintAlpha(value: number): number {
  const opacity = clampComponentSurfaceOpacity(value);
  if (opacity <= tintStart) return 0;
  if (opacity === 1) return 1;
  const rampWidth = tintAccelerationEnd - tintAccelerationStart;
  const rampProgress = Math.min(1, Math.max(0, (opacity - tintAccelerationStart) / rampWidth));
  const rampArea = rampWidth * rampProgress ** 3 * (1 - rampProgress / 2);
  const fastDistance = Math.max(0, opacity - tintAccelerationEnd);
  const additionalRate = 1 - initialTintRate;
  const total = initialTintRate * (1 - tintStart) + additionalRate * (rampWidth / 2 + 1 - tintAccelerationEnd);
  return (initialTintRate * (opacity - tintStart) + additionalRate * (rampArea + fastDistance)) / total;
}

function withOpacity(value: string, opacity: number): string {
  const expanded = value.length === 4 || value.length === 5
    ? `#${[...value.slice(1)].map((digit) => digit.repeat(2)).join('')}` : value;
  if (!/^\x23[\da-f]{6}(?:[\da-f]{2})?$/i.test(expanded)) return value;
  const percentage = Number((opacity * 100).toFixed(1));
  return `color-mix(in srgb, ${expanded.slice(0, 7)} ${percentage}%, transparent)`;
}

export function componentSurfaceOpacity(): number {
  if (componentSurfaceOpacityPreference === undefined) {
    try {
      const raw = localStorage.getItem(componentSurfaceOpacityStorageKey);
      const saved = raw === null ? Number.NaN : Number(raw);
      componentSurfaceOpacityPreference = Number.isFinite(saved) ? clampComponentSurfaceOpacity(saved) : 0.7;
    } catch {
      componentSurfaceOpacityPreference = 0.7;
    }
  }
  return componentSurfaceOpacityPreference;
}

export function componentSurfaceCssValue(theme: ThemeName, opacity = componentSurfaceOpacity()): string {
  return withOpacity(themes[theme].colors['--lc-content-surface'], componentTintAlpha(opacity));
}

export function componentMaterialProperties(theme: ThemeName, opacity = 0.7): Record<string, string> {
  const palette = themes[theme];
  const value = clampComponentSurfaceOpacity(opacity);
  const alpha = componentTintAlpha(value);
  const libraryCardAlpha = cardAlphaFloor + (1 - cardAlphaFloor) * value;
  const frost = Math.min(1, value / fullFrostThreshold);
  const blur = palette.material.blur * frost;
  const saturation = 1 + (palette.material.saturation - 1) * frost;
  const properties: Record<string, string> = {
    '--copylc-choice-fill': withOpacity(palette.colors['--lc-selected-background'], selectionAlphaFloor + (1 - selectionAlphaFloor) * alpha),
    '--copylc-library-card-surface': withOpacity(palette.colors['--lc-content-surface'], libraryCardAlpha),
    '--copylc-library-card-hover': withOpacity(palette.colors['--lc-hover-background'], libraryCardAlpha),
    '--copylc-preview-surface': palette.colors['--lc-surface'],
    '--copylc-preview-raised': palette.colors['--lc-raised'],
    '--copylc-preview-hover': palette.colors['--lc-hover-background'],
    '--copylc-material-blur': `${palette.material.blur}px`,
    '--copylc-material-saturation': String(palette.material.saturation),
    '--copylc-control-backdrop': value === 0 || value === 1 ? 'none'
      : `blur(${blur}px) saturate(${saturation})`,
  };
  for (const key of ['--lc-background', '--lc-surface', '--lc-raised', '--lc-input-background',
    '--lc-hover-background', '--lc-selected-background', '--lc-success-background',
    '--lc-activity-1', '--lc-activity-2', '--lc-activity-3', '--lc-activity-4']) {
    const color = palette.colors[key].replace(/var\((--lc-[\w-]+)\)/g, (_match, reference) => palette.colors[reference]);
    properties[`--copylc-material${key.slice('--lc'.length)}`] = withOpacity(color, alpha);
  }
  for (const key of ['--lc-gradient-primary', '--lc-gradient-success', '--lc-gradient-secondary']) {
    properties[`--copylc-material${key.slice('--lc'.length)}`] = palette.colors[key]
      .replace(/#[\da-f]{3,8}\b/gi, (color) => withOpacity(color, Math.max(cardAlphaFloor, alpha)));
  }
  return properties;
}

export function applyComponentSurfaceOpacity(theme: ThemeName) {
  const root = document.documentElement;
  const opacity = componentSurfaceOpacity();
  root.toggleAttribute('data-copylc-frosted-surfaces', opacity > 0 && opacity < 1);
  root.style?.setProperty('--lc-content-surface', componentSurfaceCssValue(theme, opacity));
  for (const [key, value] of Object.entries(componentMaterialProperties(theme, opacity))) {
    root.style?.setProperty(key, value);
  }
}

export function refreshComponentSurfaceOpacity(theme = currentTheme()) {
  componentSurfaceOpacityPreference = undefined;
  applyComponentSurfaceOpacity(theme);
}

export function selectComponentSurfaceOpacity(opacity: number) {
  componentSurfaceOpacityPreference = clampComponentSurfaceOpacity(opacity);
  try { localStorage.setItem(componentSurfaceOpacityStorageKey, String(componentSurfaceOpacityPreference)); } catch {}
  applyComponentSurfaceOpacity(currentTheme());
  window.dispatchEvent(new Event(componentSurfaceOpacityChangeEvent));
}

export function applyTheme(theme: ThemeName, background: string) {
  const root = document.documentElement;
  root.classList.remove('theme--light', 'theme--dark');
  root.classList.add(`theme--${theme}`);
  root.setAttribute('data-mantine-color-scheme', theme);
  applyComponentSurfaceOpacity(theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background);
}

export function avatarSource(theme: ThemeName): string {
  const colors = themes[theme].colors;
  const background = colors['--lc-neutral-background'];
  const foreground = colors['--lc-neutral-text'];
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">'
    + `<rect width="96" height="96" rx="48" fill="${background}"/>`
    + `<circle cx="48" cy="35" r="17" fill="${foreground}"/>`
    + `<path d="M17 88a31 31 0 0 1 62 0" fill="${foreground}"/></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function themeStyles(): string {
  const styles = (['dark', 'light'] as const).map((theme) => {
    const declarations = Object.entries({ ...themes[theme].colors, ...componentMaterialProperties(theme) })
      .map(([key, value]) => `${key}:${value};`).join('');
    const selector = theme === 'dark' ? '.copylc-ui' : '.copylc-ui.theme--light';
    return `${selector}{color-scheme:${theme};${declarations}--lc-avatar-image:url("${avatarSource(theme)}");}`;
  }).join('\n');
  return `${styles}\n`;
}

export function monacoDefinition(theme: ThemeName): Monaco.editor.IStandaloneThemeData {
  const palette = themes[theme];
  const colors: Record<string, string> = {};
  const expand = (value: string) => value.length === 4 || value.length === 5
    ? `#${[...value.slice(1)].map((digit) => digit.repeat(2)).join('')}` : value;
  for (const category of ['colors', 'syntax'] as const) {
    for (const [role, identifiers] of Object.entries(monacoBindings[category])) {
      for (const identifier of identifiers) colors[identifier] = expand(palette[category][role]);
    }
  }
  return {
    base: theme === 'dark' ? 'vs-dark' : 'vs',
    inherit: false,
    colors,
    rules: [
      { token: '', foreground: expand(palette.colors['--lc-text']).slice(1), background: expand(palette.colors['--lc-input-background']).slice(1) },
      ...Object.entries(palette.syntax).map(([token, color]) => ({ token, foreground: expand(color).slice(1) })),
      { token: 'attribute.name', foreground: expand(palette.syntax.variable).slice(1) },
      { token: 'attribute.value', foreground: expand(palette.syntax.string).slice(1) },
      { token: 'string.key.json', foreground: expand(palette.syntax.key).slice(1) },
      { token: 'metatag', foreground: expand(palette.syntax.keyword).slice(1) },
      { token: 'meta', foreground: expand(palette.syntax.annotation).slice(1) },
      { token: 'predefined.sql', foreground: expand(palette.syntax.constant).slice(1) },
      { token: 'invalid', foreground: expand(palette.colors['--lc-error']).slice(1) },
      { token: 'delimiter', foreground: expand(palette.colors['--lc-text']).slice(1) },
      { token: 'emphasis', fontStyle: 'italic' },
      { token: 'strong', fontStyle: 'bold' },
    ],
  };
}

export function transparentMonacoDefinition(definition: Monaco.editor.IStandaloneThemeData): Monaco.editor.IStandaloneThemeData {
  const transparent = themes[currentTheme()].colors['--lc-editor-transparent'];
  return { ...definition, colors: { ...definition.colors,
    'editor.background': transparent, 'editorGutter.background': transparent, 'minimap.background': transparent,
  } };
}

export function registerMonacoThemes(monaco: typeof Monaco) {
  for (const theme of ['light', 'dark'] as const) {
    monaco.editor.defineTheme(`copylc-${theme}`, monacoDefinition(theme));
    monaco.editor.defineTheme(`copylc-transparent-${theme}`, transparentMonacoDefinition(monacoDefinition(theme)));
  }
}

export function editorBackgroundTransparent(): boolean {
  if (transparentPreference === undefined) {
    try { transparentPreference = localStorage.getItem(editorTransparencyStorageKey) === 'true'; } catch {
      transparentPreference = false;
    }
  }
  return transparentPreference;
}

export function selectEditorBackground(transparent: boolean) {
  transparentPreference = transparent;
  try { localStorage.setItem(editorTransparencyStorageKey, String(transparent)); } catch {}
  window.dispatchEvent(new Event('copylc-editor-theme-change'));
}

export function editorTheme(): EditorThemeName {
  if (editorPreference === undefined) {
    try {
      const saved = localStorage.getItem(editorThemeStorageKey);
      if (isEditorTheme(saved)) editorPreference = saved;
      else {
        const inherited = JSON.parse(localStorage.getItem('editor.config') || '{}').theme;
        editorPreference = isEditorTheme(inherited) ? inherited : null;
      }
    } catch {
      editorPreference = null;
    }
  }
  return editorPreference ?? currentTheme();
}

export function selectEditorTheme(theme: EditorThemeName) {
  editorPreference = theme;
  try { localStorage.setItem(editorThemeStorageKey, theme); } catch {}
  window.dispatchEvent(new Event('copylc-editor-theme-change'));
}

export function monacoTheme(): string {
  const theme = editorTheme();
  if (editorBackgroundTransparent()) return `copylc-transparent-${theme}`;
  return isTheme(theme) ? `copylc-${theme}` : theme;
}

export async function loadEditorTheme(theme: EditorThemeName, monaco: typeof Monaco): Promise<Monaco.editor.IStandaloneThemeData> {
  if (isTheme(theme)) return monacoDefinition(theme);
  if (!editorDefinitions.has(theme)) {
    const pending = (async () => {
      const response = await fetch(`${UiContext.cdn_prefix}monaco/themes/${editorThemes[theme]}.json`);
      if (!response.ok) throw new Error(`Theme request failed: ${response.status}`);
      const definition: Monaco.editor.IStandaloneThemeData = await response.json();
      const palette = themes[definition.base === 'vs' || definition.base === 'hc-light' ? 'light' : 'dark'];
      definition.colors = { ...definition.colors,
        'minimapSlider.background': palette.colors['--lc-minimap-viewport'],
        'minimapSlider.hoverBackground': palette.colors['--lc-minimap-viewport'],
        'minimapSlider.activeBackground': palette.colors['--lc-minimap-viewport'],
      };
      monaco.editor.defineTheme(theme, definition);
      monaco.editor.defineTheme(`copylc-transparent-${theme}`, transparentMonacoDefinition(definition));
      return definition;
    })();
    editorDefinitions.set(theme, pending);
    void pending.catch(() => { if (editorDefinitions.get(theme) === pending) editorDefinitions.delete(theme); });
  }
  return editorDefinitions.get(theme);
}

export function watchMonacoTheme(load: () => Promise<{ monaco: typeof Monaco }>) {
  let disposed = false;
  let loading = false;
  const subscriptions: Monaco.IDisposable[] = [];
  const editors = new Map<Monaco.editor.ICodeEditor, () => void>();
  let discover: MutationObserver;
  async function connect() {
    if (loading || disposed || !document.querySelector('.monaco-editor')) return;
    loading = true;
    try {
      const { monaco } = await load();
      if (disposed) return;
      registerMonacoThemes(monaco);
      let revision = 0;
      const sync = async () => {
        const current = ++revision;
        const theme = editorTheme();
        const transparent = editorBackgroundTransparent();
        try {
          const definition = await loadEditorTheme(theme, monaco);
          if (!disposed && current === revision) {
            monaco.editor.defineTheme(`copylc-transparent-${theme}`, transparentMonacoDefinition(definition));
            monaco.editor.setTheme(monacoTheme());
            document.querySelector('#copylc-code-workspace')?.classList.toggle('copylc-editor-transparent', transparent);
          }
        } catch {
          if (!disposed && current === revision) {
            monaco.editor.setTheme(transparent ? `copylc-transparent-${currentTheme()}` : `copylc-${currentTheme()}`);
            document.querySelector('#copylc-code-workspace')?.classList.toggle('copylc-editor-transparent', transparent);
          }
        }
      };
      const storage = (event: StorageEvent) => {
        if (event.storageArea !== localStorage
          || (event.key !== editorThemeStorageKey && event.key !== editorTransparencyStorageKey && event.key !== null)) return;
        editorPreference = undefined;
        transparentPreference = undefined;
        void sync();
      };
      window.addEventListener('copylc-editor-theme-change', sync);
      window.addEventListener('storage', storage);
      subscriptions.push({ dispose: () => {
        window.removeEventListener('copylc-editor-theme-change', sync);
        window.removeEventListener('storage', storage);
      } });
      const bind = (editor: Monaco.editor.ICodeEditor) => {
        if (editors.has(editor)) return;
        const standalone = editor as Monaco.editor.IStandaloneCodeEditor;
        const update = standalone.updateOptions;
        const apply: typeof update = (options) => update.call(standalone,
          options.theme === undefined ? options : { ...options, theme: monacoTheme() });
        standalone.updateOptions = apply;
        const cleanup = editor.onDidDispose(() => {
          if (standalone.updateOptions === apply) standalone.updateOptions = update;
          editors.delete(editor);
        });
        editors.set(editor, () => {
          cleanup.dispose();
          if (standalone.updateOptions === apply) standalone.updateOptions = update;
        });
      };
      const afterCreate = (editor: Monaco.editor.ICodeEditor) => {
        bind(editor);
        queueMicrotask(() => queueMicrotask(() => { if (!disposed) sync(); }));
      };
      monaco.editor.getEditors().forEach(bind);
      subscriptions.push(monaco.editor.onDidCreateEditor(afterCreate), monaco.editor.onDidCreateDiffEditor(() => {
        monaco.editor.getEditors().forEach(bind);
        queueMicrotask(() => { if (!disposed) sync(); });
      }));
      const observer = new MutationObserver(sync);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-mantine-color-scheme'] });
      subscriptions.push({ dispose: () => observer.disconnect() });
      discover.disconnect();
      sync();
    } catch {
      loading = false;
    }
  }
  discover = new MutationObserver(() => { void connect(); });
  discover.observe(document.body, { childList: true, subtree: true });
  void connect();
  window.addEventListener('pagehide', () => {
    disposed = true;
    discover.disconnect();
    for (const subscription of subscriptions) subscription.dispose();
    for (const cleanup of editors.values()) cleanup();
    editors.clear();
  }, { once: true });
}
