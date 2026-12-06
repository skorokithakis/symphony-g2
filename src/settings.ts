import type { EvenAppBridge } from '@evenrealities/even_hub_sdk'

export type Settings = {
  symphonyBaseUrl: string
  symphonyToken: string
  sonioxApiKey: string
  sonioxRegion: string
}

export type SettingKey = keyof Settings

/*
 * The bridge scopes local storage to the app, so the keys need no prefix. They
 * are kept separate from the DOM ids because renaming a form field must not
 * lose whatever the user already saved.
 */
const STORAGE_KEYS: Record<SettingKey, string> = {
  symphonyBaseUrl: 'symphonyBaseUrl',
  symphonyToken: 'symphonyToken',
  sonioxApiKey: 'sonioxApiKey',
  sonioxRegion: 'sonioxRegion',
}

/* User-facing names, used when telling the glasses what is still missing. */
export const SETTING_LABELS: Record<SettingKey, string> = {
  symphonyBaseUrl: 'Symphony base URL',
  symphonyToken: 'Symphony API token',
  sonioxApiKey: 'Soniox API key',
  sonioxRegion: 'Soniox region',
}

const SETTING_KEYS = Object.keys(STORAGE_KEYS) as SettingKey[]

/*
 * The bridge returns an empty string for keys that were never written, so
 * "missing" and "empty" are the same thing here.
 */
/*
 * Shell values from the dev server, used only when nothing is stored. A value
 * saved in the form always wins, so the form stays the way to override them.
 */
const DEVELOPMENT_DEFAULTS: Settings = {
  symphonyBaseUrl: __DEFAULT_SYMPHONY_BASE_URL__,
  symphonyToken: __DEFAULT_SYMPHONY_TOKEN__,
  sonioxApiKey: __DEFAULT_SONIOX_API_KEY__,
  sonioxRegion: __DEFAULT_SONIOX_REGION__,
}

export async function loadSettings(bridge: EvenAppBridge): Promise<Settings> {
  const values = await Promise.all(
    SETTING_KEYS.map((key) => bridge.getLocalStorage(STORAGE_KEYS[key])),
  )
  return Object.fromEntries(
    SETTING_KEYS.map((key, index) => [
      key,
      values[index].trim() || DEVELOPMENT_DEFAULTS[key].trim(),
    ]),
  ) as Settings
}

/*
 * Saved in parallel because each call is a round trip through the native
 * bridge, and the form is only usable again once all of them land. The caller
 * needs the result because a failed write must not be reported as saved.
 */
export async function saveSettings(
  bridge: EvenAppBridge,
  settings: Settings,
): Promise<boolean> {
  const results = await Promise.all(
    SETTING_KEYS.map((key) =>
      bridge.setLocalStorage(STORAGE_KEYS[key], settings[key]),
    ),
  )
  return results.every(Boolean)
}

export function missingSettings(settings: Settings): SettingKey[] {
  return SETTING_KEYS.filter(
    (key) => key !== 'sonioxRegion' && settings[key] === '',
  )
}

/*
 * The queue only reads tickets and acts on them, so it can run before the
 * Soniox key exists. Voice replies require that key, but blocking the queue on
 * it would hide work the user can already triage. The region is optional too:
 * an empty value means the US endpoint, which is where every account starts.
 */
export function missingSymphonySettings(settings: Settings): SettingKey[] {
  return SETTING_KEYS.filter(
    (key) =>
      key !== 'sonioxApiKey' && key !== 'sonioxRegion' && settings[key] === '',
  )
}
