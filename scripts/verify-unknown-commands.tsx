/**
 * `sendUnknownCommands` over the real `Chat`: on (the default) an unknown
 * `/name` line is plain text for the model; off it is refused with a notice,
 * nothing reaches the session (launchpad, Enter, or steer into a running turn)
 * and the draft stays. The refusal reads names loosely (`/Model`, `/ação`),
 * while paths, pasted `/* comments`, mid-line mentions, a leading space and
 * built-in commands are unaffected. `unknownCommandName` is checked directly
 * for the shapes a terminal run cannot reach (catalog-only names).
 *
 * Run: node --import tsx/esm scripts/verify-unknown-commands.tsx
 */
import './lib/fake-home.mjs' // must stay first: DATA_DIR resolves at import time
process.env.FORCE_COLOR = '3'

const [{ Writable, PassThrough }, React, { Terminal: XTerm }, ui, { Chat }, { QuestionStore }, { ApprovalStore }, { createChannel }, { setLang, t }, { default: instances }, { settled, sleep, viewportLines }, { kernelEntriesOf }, { listBackends }, { applySendUnknownCommands }] =
  await Promise.all([
    import('node:stream'),
    import('react'),
    import('@xterm/headless'),
    import('../src/ui.js'),
    import('../src/screens/Chat.js'),
    import('../src/dsh-adapter/questions.js'),
    import('../src/dsh-adapter/approvals.js'),
    import('../src/dsh-adapter/channel.js'),
    import('../src/i18n.js'),
    import('../src/ink/instances.js'),
    import('./lib/term-test.mjs'),
    import('../src/components/kernelCatalog.js'),
    import('../src/dsh-adapter/backend-registry.js'),
    import('../src/tuiDisplayPrefs.js'),
  ])
const { unknownCommandName } = await import('../src/commands.js')
import type { AgentEvent, AgentEventMeta } from '../src/agent/events.js'
import type { AgentInput, AgentSession, SubmitPlacement } from '../src/agent/session.js'

setLang('en')
let passed = 0
const check = (label: string, ok: boolean, detail = ''): void => {
  if (!ok) throw new Error(`${label}${detail ? `\n${detail}` : ''}`)
  passed += 1
  console.log(`PASS ${label}`)
}

const submits: { input: AgentInput; placement: SubmitPlacement }[] = []
const listeners = new Set<(batch: readonly AgentEvent[], meta: AgentEventMeta) => void>()
const session: AgentSession = {
  ref: { backendId: 'claude', sessionId: '55555555-5555-4555-8555-555555555555' },
  cwd: process.cwd(),
  status: 'idle',
  capabilities: { native: {} },
  history: () => Promise.resolve([]),
  subscribe(listener) {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  },
  submit(input, placement) {
    submits.push({ input, placement })
    return Promise.resolve({ accepted: true })
  },
  cancel: () => Promise.resolve({ stillQueued: [] }),
  dispose: () => Promise.resolve(),
}
const emit = (events: readonly AgentEvent[]): void => {
  for (const listener of [...listeners]) listener(events, { replay: false, wake: 'sync' })
}

const ctx = {
  on: () => () => undefined,
  get: () => undefined,
  logger: { warn: () => undefined, info: () => undefined, debug: () => undefined },
} as never

const COLS = 100
const ROWS = 30
class FakeStdin extends PassThrough {
  isTTY = true
  setRawMode() { return this }
  ref() { return this }
  unref() { return this }
}

/** Render the real Chat over the fake session; `launchpadOnBoot` opens the landing page. */
async function mount(launchpadOnBoot: boolean) {
  const channel = createChannel(ctx, session, { model: 'fake-model', provider: '', cwd: process.cwd(), activity: false, backendLabel: 'Fake Agent' })
  const term = new XTerm({ cols: COLS, rows: ROWS, scrollback: 200, allowProposedApi: true })
  class FakeStdout extends Writable {
    columns = COLS
    rows = ROWS
    isTTY = true
    _write(chunk: unknown, _encoding: BufferEncoding, callback: () => void): void { term.write(String(chunk), callback) }
  }
  const stdin = new FakeStdin()
  const stdout = new FakeStdout()
  const instance = await ui.render(
    React.createElement(Chat, {
      channel: channel as never,
      questionStore: new QuestionStore(),
      approvalStore: new ApprovalStore(),
      onExit: () => undefined,
      fullscreen: false,
      kernelEntries: kernelEntriesOf(listBackends()),
      trajectorySeen: true,
      launchpadOnBoot,
    }),
    { stdout: stdout as never, stdin: stdin as never, stderr: stdout as never, exitOnCtrlC: false, patchConsole: false },
  )
  for (const value of instances.values()) instances.set(process.stdout, value)
  return {
    channel,
    stdin,
    screen: (): string => viewportLines(term, ROWS).join('\n'),
    toasts: (): string => channel.notifications.map(item => item.text).join(' | '),
    unmount(): void {
      instance.unmount()
      channel.releaseContributions()
      term.dispose()
    },
  }
}

const texts = (): string => JSON.stringify(submits.map(entry => entry.input.text))
let stdin: InstanceType<typeof FakeStdin>
const typeLine = async (text: string): Promise<void> => {
  for (const char of text) stdin.write(char)
  // 固定窗:pacing the prompt applies typed characters on its own render tick.
  await sleep(60)
}
const clearLine = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) stdin.write('\x7f')
  // 固定窗:pacing backspaces land before the next keystroke batch.
  await sleep(60)
}
// The typed names match no menu entry, so Enter submits the line as typed.
const submitTyped = async (text: string): Promise<void> => {
  await typeLine(text)
  stdin.write('\r')
}

// ── The shape rule, without a terminal. ──
{
  const catalog = [{ name: 'my-skill' }, { name: '3d-model' }, { name: 'plugin:cmd' }]
  const refused: [string, string][] = [
    ['/nosuchcmd', 'nosuchcmd'], ['/nosuchcmd args', 'nosuchcmd'], ['/Model x', 'Model'], ['/ação teste', 'ação'],
    ['/no-such:cmd x', 'no-such:cmd'], ['/tmp', 'tmp'], ['/typo\nsecond line', 'typo'],
  ]
  for (const [line, name] of refused) {
    check(`shape: ${JSON.stringify(line)} is refused as /${name}`, unknownCommandName(line, catalog) === name, String(unknownCommandName(line, catalog)))
  }
  const sent = ['/help', '/help me', '/my-skill', '/3d-model', '/plugin:cmd go', '/home/user/x', '/home/user', '/* comment */', '/** doc', '//x',
    '/', '/ x', '/1x', ' /nosuchcmd', 'text /nosuchcmd']
  for (const line of sent) {
    check(`shape: ${JSON.stringify(line)} is not refused`, unknownCommandName(line, catalog) === undefined, String(unknownCommandName(line, catalog)))
  }
}

// ── Landing page: submitLaunchpad refuses before the page closes. ──
{
  applySendUnknownCommands(false)
  const page = await mount(true)
  stdin = page.stdin
  try {
    // 固定窗:pacing the key handlers attach after the first frame.
    await sleep(300)
    await submitTyped('/nosuchcmd from the launchpad')
    const refusal = t('command-not-found-kept', { name: 'nosuchcmd' })
    check('launchpad off: the refusal is shown on the page', await settled(() => page.screen().includes(refusal)), page.screen())
    check('launchpad off: nothing reached the model and the draft stays',
      submits.length === 0 && page.screen().includes('/nosuchcmd from the launchpad'), `${texts()} | ${page.screen()}`)
    await clearLine()
    await submitTyped('/Nosuchcmd capital')
    check('launchpad off: a capitalized name is refused too',
      await settled(() => page.screen().includes(t('command-not-found-kept', { name: 'Nosuchcmd' }))) && submits.length === 0, page.screen())
    // The page trims what it submits, but the refusal reads the raw line.
    await clearLine()
    await submitTyped(' /nosuchcmd spaced')
    check('launchpad off: a leading space sends the line as text',
      await settled(() => submits.length === 1) && submits[0]!.input.text.trim() === '/nosuchcmd spaced', texts())
  } finally {
    page.unmount()
  }
  applySendUnknownCommands(true)
  submits.length = 0
}

// ── Composer: tryRunCommand is the chokepoint for Enter and steer. ──
const composer = await mount(false)
const { screen, toasts, unmount } = composer
stdin = composer.stdin
const sends = async (text: string): Promise<boolean> => {
  const before = submits.length
  await clearLine()
  await submitTyped(text)
  return await settled(() => submits.length === before + 1) && submits.at(-1)!.input.text.trim() === text.trim()
}
// Each case uses its own name: notices stay listed, so a reused name could pass on an old one.
const refuses = async (text: string, name: string): Promise<boolean> => {
  const before = submits.length
  await clearLine()
  await submitTyped(text)
  return await settled(() => toasts().includes(t('command-not-found-kept', { name }))) && submits.length === before
}
try {
  // 固定窗:pacing the key handlers attach after the first frame.
  await sleep(300)

  // Default: the long-standing behavior, an unknown name is plain text.
  check('default: an unknown /name line goes to the model as text', await sends('/nosuchcmd hello'), texts())
  check('default: a capitalized one too', await sends('/Othername hello'), texts())

  applySendUnknownCommands(false)
  check('off: the unknown command is refused with a notice', await refuses('/nosuchcmd again', 'nosuchcmd'), `${toasts()} | ${texts()}`)
  check('off: the draft stays in the composer', screen().includes('/nosuchcmd again'), screen())
  check('off: a capitalized name is refused', await refuses('/Model x', 'Model'), `${toasts()} | ${texts()}`)
  check('off: a non-ASCII name is refused', await refuses('/ação teste', 'ação'), `${toasts()} | ${texts()}`)
  check('off: a namespaced-looking name is refused', await refuses('/no-such:cmd x', 'no-such:cmd'), `${toasts()} | ${texts()}`)

  // A running turn: Enter would steer; the refusal must win there too.
  emit([{ type: 'turn.start', turn: 1, origin: 'user', time: Date.now() }])
  check('off: while working it is refused, not steered in', await refuses('/typo now', 'typo'), `${toasts()} | ${texts()}`)
  emit([{ type: 'turn.end', turn: 1, reason: { kind: 'completed' }, time: Date.now() }])

  // Not command-shaped, or deliberately escaped: all still reach the model.
  check('off: a path at the start is still sent', await sends('/home/user/notes.txt has a bug'), texts())
  check('off: a command mentioned mid-line is still sent', await sends('why does /nosuchcmd fail?'), texts())
  check('off: a pasted C comment is still sent', await sends('/* explain this */'), texts())
  check('off: a leading space sends an unknown name as text', await sends(' /nosuchcmd spaced'), texts())

  // A built-in still runs locally and never reaches the model.
  const before = submits.length
  await clearLine()
  await submitTyped('/help')
  check('off: a built-in command still runs', await settled(() => screen().includes('/help') || screen().toLowerCase().includes('shortcuts')) && submits.length === before, `${texts()} | ${screen()}`)
  stdin.write('\x1b')
  // 固定窗:pacing Esc closes the help view before the next keystrokes.
  await sleep(80)

  applySendUnknownCommands(true)
  check('back on: the unknown line goes to the model again', await sends('/nosuchcmd back on'), texts())
} finally {
  unmount()
}
console.log(`\nverify-unknown-commands OK (${passed} checks)`)
process.exit(0)
