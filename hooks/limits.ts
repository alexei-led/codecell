import type { PluginOptions } from 'claude-code'

/** Seconds. */
export type Limits = {
  timeout: number
  maxTimeout: number
  backgroundTimeout: number
}

export const positive = (value: unknown, otherwise: number) =>
  Number(value) > 0 ? Number(value) : otherwise

export const readLimits = (options: PluginOptions): Limits => {
  const maxTimeout = positive(options.maxTimeout, 600)

  return {
    timeout: Math.min(positive(options.timeout, 120), maxTimeout),
    maxTimeout,
    backgroundTimeout: positive(options.backgroundTimeout, 3600),
  }
}
