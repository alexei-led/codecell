import type { PluginOptions } from 'claude-code'
import { LONGEST } from './options'

/** Seconds. */
export type Limits = {
  timeout: number
  maxTimeout: number
  backgroundTimeout: number
}

const positive = (value: unknown, otherwise: number) =>
  Number(value) > 0 ? Number(value) : otherwise

export const readLimits = (options: PluginOptions): Limits => {
  const maxTimeout = Math.min(positive(options.maxTimeout, 600), LONGEST)

  return {
    timeout: Math.min(positive(options.timeout, 120), maxTimeout),
    maxTimeout,
    backgroundTimeout: positive(options.backgroundTimeout, 3600),
  }
}

/** A call's time limit: what it asks for, up to the most. A background run's default is its most. */
export const limitFor = (limits: Limits, asked: unknown, isBackground = false) =>
  isBackground
    ? Math.min(positive(asked, limits.backgroundTimeout), limits.backgroundTimeout)
    : Math.min(positive(asked, limits.timeout), limits.maxTimeout)
