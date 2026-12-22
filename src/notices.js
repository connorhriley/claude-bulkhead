'use strict'
// What the user sees at SessionStart: what orphan-reaper stopped since the last notice, one line the
// first time bulkhead runs, and one line, once, after it has blocked a few commands. All of it lives
// as small files in the state dir. Every function fails open and returns nothing on any error.
const fs = require('fs')
const path = require('path')
const { shortPath } = require('./cli-util')
const { readEvents } = require('./events')

const PENDING = 'reaped-pending.jsonl'
const FIRST_RUN = 'first-run'
const STAR_ASKED = 'star-asked' // the scan report writes the same marker: one ask per machine
const STAR_AFTER = 5
const REPO = 'https://github.com/dooly6276/claude-bulkhead'
const MAX_SHOWN = 3
const MAX_PENDING_BYTES = 64 * 1024

const FIRST_RUN_TEXT = 'bulkhead is on: it blocks commands that would hit other Claude Code sessions. See what it did: bulkhead log. Check your setup: bulkhead doctor.'

// "vite", "node srv.js", "python3 app.py": the program and the script it runs, not the whole line.
function label(cmd, name) {
  const words = String(cmd || name || '').trim().match(/"[^"]*"|'[^']*'|\S+/g) || []
  const base = w => String(w).replace(/^["']|["']$/g, '').split(/[\\/]/).pop().replace(/\.exe$/i, '')
  const prog = base(words[0]) || base(name) || 'process'
  const arg = words.slice(1).find(w => !w.startsWith('-'))
  if (!arg) return prog
  const bin = /node_modules[\\/](?:\.bin|[^\\/]+[\\/]bin)[\\/]/.test(arg) ? base(arg).replace(/\.m?js$/, '') : null
  if (bin) return bin
  return `${prog} ${base(arg)}`
}

// done: the { orphan, pids } list run() stops; ports: [{ port, pid }] from the same process table.
function items(done, ports = [], projectOf = () => null) {
  return done.map(({ orphan: o, pids }) => {
    const hit = ports.find(l => pids.includes(l.pid))
    return { label: label(o.cmd, o.name), port: hit ? hit.port : null, project: projectOf(o) }
  })
}

function append(dir, list, now = Date.now()) {
  if (!list.length) return false
  try {
    const file = path.join(dir, PENDING)
    let size = 0
    try { size = fs.statSync(file).size } catch {}
    if (size > MAX_PENDING_BYTES) return false
    fs.mkdirSync(dir, { recursive: true })
    fs.appendFileSync(file, list.map(i => JSON.stringify({ time: now, ...i })).join('\n') + '\n')
    return true
  } catch {
    return false
  }
}

// Takes the pending list: renaming first means two sessions starting together never both print it.
function claim(dir) {
  const file = path.join(dir, PENDING)
  const mine = `${file}.${process.pid}`
  try {
    fs.renameSync(file, mine)
  } catch {
    return []
  }
  try {
    return fs.readFileSync(mine, 'utf8').split('\n').flatMap(l => {
      try { return [JSON.parse(l)] } catch { return [] }
    })
  } catch {
    return []
  } finally {
    try { fs.unlinkSync(mine) } catch {}
  }
}

function format(list, home) {
  if (!list.length) return null
  const shown = list.slice(0, MAX_SHOWN).map(i => {
    const where = i.project ? ` (${shortPath(i.project, home)})` : ''
    return `${i.label}${i.port ? ` :${i.port}` : ''}${where}`
  })
  const more = list.length > MAX_SHOWN ? `, and ${list.length - MAX_SHOWN} more` : ''
  const n = list.length
  return `bulkhead stopped ${n} leftover${n === 1 ? '' : 's'} from ended sessions: ${shown.join(', ')}${more}. Keep one next time with BULKHEAD_KEEP=1. Details: bulkhead log --guard orphan-reaper`
}

// The first-run line once, and only once: the marker is created before anything is printed. A state
// dir that already has a log belongs to an install from before this notice, and gets no line.
function firstRun(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const used = ['guards.log', 'events.jsonl'].some(n => fs.existsSync(path.join(dir, n)))
    fs.writeFileSync(path.join(dir, FIRST_RUN), `${new Date().toISOString()}\n`, { flag: 'wx' })
    return used ? null : FIRST_RUN_TEXT
  } catch {
    return null
  }
}

// Asked once per machine, and only after the guards have blocked something here: people who install
// the plugin never pass the repository page. A headless run shows nobody the message, so it leaves
// the marker alone. The marker is written first, so a failed write means no ask at all.
function starAsk(dir, env = process.env) {
  if (env.CI || /^sdk/i.test(env.CLAUDE_CODE_ENTRYPOINT || '')) return null
  try {
    const marker = path.join(dir, STAR_ASKED)
    if (fs.existsSync(marker)) return null
    const n = readEvents(dir).filter(e => e.guard !== 'orphan-reaper').length
    if (n < STAR_AFTER) return null
    fs.writeFileSync(marker, `${new Date().toISOString()}\n`, { flag: 'wx' })
    return `bulkhead has blocked ${n} commands on this machine so far (bulkhead log lists them). If that helped, a star helps other Claude Code users find it: ${REPO} (shown once)`
  } catch {
    return null
  }
}

module.exports = { label, items, append, claim, format, firstRun, starAsk, FIRST_RUN_TEXT, PENDING, FIRST_RUN, STAR_ASKED, STAR_AFTER }
