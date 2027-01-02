import type { EngineInterface, PluginOptions, PromptOrigin } from 'claude-code'
import { reset, save } from './actions'
import { stopJob } from './jobs'
import { describe } from './kernel'
import { readView, waitsOf } from './live'
import {
  CHOICE_ABOUT,
  isChoice,
  isOption,
  isProgram,
  type Manifest,
  NAMES,
  OPTIONS,
  type OptionName,
  parse,
  shown,
  valuesOf,
} from './options'
import { openPane } from './pane'
import { stopMain } from './pool'
import { clock, ENDINGS, linesOf, markOf, short, time, took } from './text'
import { check, getManifest, rowsOf } from './versions'

export const NAME = 'codecell'
export const ALIAS = 'code-cell'

type Word = { name: string; about: string; takes?: 'option' | 'job' }

/** The words after `/codecell`: what runs, the hint and the typeahead read this. */
export const WORDS: Word[] = [
  { name: 'status', about: 'What runs, and the idle interpreters' },
  { name: 'runtimes', about: 'Python, Bun, uv and Claude Code versions' },
  { name: 'calls', about: 'The last calls' },
  { name: 'stats', about: 'Calls, errors and savings for 7 days, or as many as given' },
  { name: 'get', about: 'Show an option', takes: 'option' },
  { name: 'set', about: 'Change an option', takes: 'option' },
  { name: 'unset', about: 'Back to the default', takes: 'option' },
  { name: 'stop', about: 'Stop the running call or a job', takes: 'job' },
  { name: 'reset', about: 'Reset the idle interpreters' },
  { name: 'doctor', about: 'Check what can fail' },
  { name: 'help', about: 'What these words do' },
]

export const ARGUMENT_HINT = `[${WORDS.map(({ name }) => name).join('|')}]`

type Token = { text: string; start: number; token: string }
type Suggestion = { text: string; label?: string; description?: string }

const LEAD = new RegExp(`^/(?:${NAME}|${ALIAS})\\s+(?:(\\S+)\\s+(?:(\\S+)\\s+)?)?$`)

/**
 * The typeahead rows for the word at the cursor. Claude Code asks only while
 * there is one, never after a space, so a word that takes an option is offered
 * once for each, as `set timeout`.
 */
export function suggestions({ text, start, token }: Token, jobs: string[]) {
  const lead = LEAD.exec(text.slice(0, start))

  if (!lead) return []

  const [, word, option] = lead
  const fits = (value: string) => value.toLowerCase().startsWith(token.toLowerCase())
  const stops = ['cell', ...jobs]
  const valuesFor = ({ takes }: Word) =>
    takes === 'option' ? NAMES : takes === 'job' ? stops : []

  if (word === undefined)
    return WORDS.filter(({ name }) => fits(name)).flatMap((sub): Suggestion[] => {
      const values = valuesFor(sub)

      if (values.length === 0) return [{ text: sub.name, description: sub.about }]
      return values.map(value => ({
        // `set` needs a value next, so taking the row leaves room for it.
        text: `${sub.name} ${value}${sub.name === 'set' ? ' ' : ''}`,
        label: `${sub.name} ${value}`,
        description:
          sub.name === 'set' && isOption(value) ? OPTIONS[value].about : sub.about,
      }))
    })

  const sub = WORDS.find(({ name }) => name === word)

  if (!sub) return []
  if (option === undefined)
    return valuesFor(sub)
      .filter(fits)
      .map(value => ({
        text: word === 'set' ? `${value} ` : value,
        label: value,
        description: isOption(value) ? OPTIONS[value].about : sub.about,
      }))
  if (word !== 'set' || !isOption(option)) return []
  return OPTIONS[option].values.filter(fits).map(value => ({
    text: value,
    description: isChoice(option) ? CHOICE_ABOUT[option][value] : undefined,
  }))
}

/** Runs the report over the records of every codecell data folder. */
async function runUsage($: EngineInterface, args: string[]) {
  const { CLAUDE_PLUGIN_ROOT, CLAUDE_PLUGIN_DATA = '' } = await $.process.hookEnv()
  const data = CLAUDE_PLUGIN_DATA.replace(/\/[^/]+\/?$/, '')
  const root = await $.session.root()
  const ran = await $.process.run(
    [
      // Not `sh`: a PATH that points into the project must not choose it.
      '/bin/sh',
      `${CLAUDE_PLUGIN_ROOT}/kernel/stats.sh`,
      root,
      `${CLAUDE_PLUGIN_ROOT}/scripts/usage.py`,
      '--data',
      data,
      ...args,
    ],
    { timeoutMs: 20_000 },
  )

  if (ran.exitCode !== 0)
    throw new Error(linesOf(ran.stderr).at(-1) || 'the report failed')
  return ran.stdout
}

type Asked = { args: string; origin: PromptOrigin }

const MARKS = { ok: '✓', bad: '✗', unknown: '○' }

async function runtimesText($: EngineInterface, manifest: Manifest, isDoctor: boolean) {
  const found = await check($)
  const rows = rowsOf(found, await $.session.root())
  const { isSandboxed } = await readView($)

  return [
    `codecell ${manifest.version}`,
    ...rows.map(row =>
      `${MARKS[row.state]} ${row.name.padEnd(12)} ${row.version.padEnd(9)} ${row.note}`.trimEnd(),
    ),
    `${isSandboxed ? '●' : '○'} sandbox      ${isSandboxed ? 'on' : 'off'}`,
    ...(isDoctor
      ? [
          ...rows.flatMap(row => (row.fix ? [`  fix ${row.name}: ${row.fix}`] : [])),
          ...(isSandboxed
            ? []
            : ['  Without a sandbox, permission rules do not see plain code: /sandbox']),
        ]
      : []),
  ]
}

async function statusText($: EngineInterface, manifest: Manifest) {
  const view = await readView($)
  const { now, cell, jobs, idle, isSandboxed } = view
  const waits = waitsOf(view)

  return [
    `codecell ${manifest.version} · sandbox ${isSandboxed ? 'on' : 'off'}`,
    ...(cell
      ? [`● ${short(cell.language)} ${clock(now - cell.startedAt)} · ${cell.title}`]
      : []),
    ...jobs.map(
      job =>
        `● ${job.id} ${short(job.language)} ${clock(Date.now() - job.startedAt)} · ${job.title}`,
    ),
    ...(waits ? [`⏸ waits for you: ${waits}`] : []),
    ...(!cell && jobs.length === 0 ? ['○ Nothing runs.'] : []),
    ...(idle.length > 0 ? [`○ ${idle.map(short).join(', ')} idle, variables kept`] : []),
  ]
}

const HELP = [
  `/${NAME}                  open the pane`,
  `/${NAME} status           what runs`,
  `/${NAME} runtimes         versions`,
  `/${NAME} calls [n]        the last calls`,
  `/${NAME} stats [days]     calls, errors and savings`,
  `/${NAME} get [option]     show options`,
  `/${NAME} set <option> <value>`,
  `/${NAME} unset <option>   back to the default`,
  `/${NAME} stop [cell|job1] stop what runs`,
  `/${NAME} reset            reset idle interpreters`,
  `/${NAME} doctor           check what can fail`,
  `Options: ${NAMES.join(', ')}. /${ALIAS} works too.`,
]

async function lines(
  $: EngineInterface,
  { args, origin }: Asked,
  options: PluginOptions,
): Promise<string[]> {
  const manifest = await getManifest($)
  const [word = '', first, ...rest] = args.trim().split(/\s+/).filter(Boolean)
  const value = rest.join(' ')
  const values = valuesOf(options, manifest)
  const needsOption = `✗ Name an option: ${NAMES.join(', ')}.`
  const line = (name: OptionName) =>
    `${name.padEnd(18)} ${shown(name, values[name])}${values[name] === manifest.defaults[name] ? '  (default)' : ''}`

  switch (word) {
    case '': {
      const { isPlaced } = await openPane($)

      return [isPlaced ? 'Code pane opened.' : 'The Code pane has no room here.']
    }
    case 'status':
      return statusText($, manifest)
    case 'runtimes':
    case 'doctor':
      return runtimesText($, manifest, word === 'doctor')
    case 'calls': {
      const { recent } = await readView($)

      if (recent.length === 0) return ['No calls yet.']
      return recent
        .slice(0, Number(first) || 5)
        .map(
          call =>
            `${markOf(call).symbol} ${time(call.at)} ${short(call.language)}  ${call.title}  ${ENDINGS[call.outcome] ?? took(call.runMs)}`,
        )
    }
    case 'stats': {
      const days = Number(first ?? 7)

      if (!(days > 0)) return ['✗ stats takes a number of days.']
      try {
        const report = await runUsage($, ['--days', String(days), '--by', 'project'])

        return report.trimEnd().split('\n')
      } catch (error) {
        return [`✗ ${describe(error)}`]
      }
    }
    case 'get':
      if (first === undefined) return NAMES.map(line)
      return [isOption(first) ? line(first) : needsOption]
    case 'set':
    case 'unset': {
      if (first === undefined || !isOption(first)) return [needsOption]
      if (word === 'set' && !value) return [`✗ set ${first} needs a value.`]
      // A program to run is named here, at this prompt, not by a bridge or a mod.
      if (isProgram(first) && origin.kind !== 'composer')
        return [`✗ Change ${first} at this session's prompt, or in /config.`]

      const next = parse(first, word === 'unset' ? 'default' : value, manifest)

      return [await save($, { [first]: next }, values)]
    }
    case 'stop': {
      const { cell } = await readView($)
      const what = first ?? 'cell'

      if (what === 'cell') {
        if (!cell) return ['✗ No call runs.']
        await stopMain($)
        return ['■ Stopping the running call.']
      }
      return [
        (await stopJob($, what, true))
          ? `■ Stopping ${what}.`
          : `✗ ${what} does not run.`,
      ]
    }
    case 'reset':
      return [await reset($)]
    case 'help':
      return HELP
    default:
      return [`✗ Unknown word “${word}”. Try /${NAME} help.`]
  }
}

export async function runCommand(
  $: EngineInterface,
  asked: Asked,
  options: PluginOptions,
) {
  return { text: (await lines($, asked, options)).join('\n') }
}
