export interface Config {
  apiBaseUrl: string;
}

/**
 * The one place that reads import.meta.env. Everything else receives values from
 * the exported config object (or as function arguments).
 */
export function loadConfig(env: ImportMetaEnv = import.meta.env): Config {
  const rawBaseUrl = env.VITE_API_BASE_URL ?? env.APP_API_BASE_URL;
  const trimmed = rawBaseUrl?.trim();
  return {
    apiBaseUrl: trimmed === undefined || trimmed === "" ? "http://localhost:3001" : trimmed,
  };
}

export const config: Config = loadConfig();
