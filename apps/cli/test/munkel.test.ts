import { afterEach, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { createControlServer } from "@munkel/shared-wire/transport"
import type { ControlResponse } from "@munkel/shared-wire/control"
import { MAX_MESSAGE_CHARS } from "@munkel/shared-wire/message-limits"

// Runs the CLI as a subprocess against a fake app listening on a temporary
// Unix socket (MUNKEL_SOCKET overrides the default path).

// On Windows, `new URL(..., import.meta.url).pathname` returns
// "/C:/Users/.../src/munkel.ts" — a leading slash that Bun's subprocess
// resolver rejects with "Module not found". Strip it so the same test
// works on macOS, Linux and Windows.
const cliPath = fileURLToPath(new URL("../src/munkel.ts", import.meta.url))

let stopFakeApp: (() => void) | undefined
const tempDirs: string[] = []
const fakeAppPidFiles: string[] = []
afterEach(async () => {
  stopFakeApp?.()
  stopFakeApp = undefined
  for (const pidFile of fakeAppPidFiles.splice(0)) {
    try {
      const pid = Number(readFileSync(pidFile, "utf8").trim())
      if (Number.isInteger(pid) && pid > 0) {
        process.kill(pid)
        for (let i = 0; i < 40; i++) {
          try {
            process.kill(pid, 0)
            await Bun.sleep(25)
          } catch {
            break
          }
        }
      }
    } catch {
    }
  }
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true, maxRetries: 40, retryDelay: 50 }).catch(() => {})
  }
})

function fakeApp(respond: (request: unknown) => unknown) {
  const socketPath = join(tmpdir(), `munkel-test-${process.pid}-${Math.random().toString(36).slice(2)}.sock`)
  const requests: unknown[] = []
  const server = Bun.listen({
    unix: socketPath,
    socket: {
      data(socket, data) {
        const request = JSON.parse(data.toString())
        requests.push(request)
        socket.write(JSON.stringify(respond(request)) + "\n")
        socket.end()
      },
    },
  })
  stopFakeApp = () => server.stop(true)
  return { socketPath, requests }
}

function fakePipeApp(respond: (request: unknown) => ControlResponse) {
  // node:net's createServer({ path }) takes a Unix-domain-socket path on
  // macOS/Linux and a `\\.\pipe\<name>` path on Windows — the same
  // `createControlServer` from @munkel/shared-wire handles both. The fake
  // app thus exercises the CLI's named-pipe code path on every platform
  // (Bun listens on the same kind of path it then connects to).
  const pipePath = join(
    tmpdir(),
    `munkel-pipe-${process.pid}-${Math.random().toString(36).slice(2)}.sock`,
  )
  const requests: unknown[] = []
  let server: { close(): Promise<void> } | undefined
  let stopped = false
  // createControlServer is async; the caller awaits the returned promise via
  // runMunkelPipe below. We track the requests in a closure and resolve
  // when the test ends.
  const pending = createControlServer(pipePath, async (request) => {
    requests.push(request)
    return respond(request)
  }).then((s) => {
    server = s
    return { pipePath, requests }
  })
  stopFakeApp = () => {
    if (stopped) return
    stopped = true
    void server?.close()
  }
  return { pending, pipePath, requests }
}

async function runMunkel(args: string[], socketPath = "/nonexistent/control.sock") {
  const proc = Bun.spawn(["bun", cliPath, ...args], {
    env: { ...process.env, MUNKEL_SOCKET: socketPath },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { stdout, stderr, exitCode }
}

async function runMunkelPipe(args: string[], pipePath: string) {
  const proc = Bun.spawn(["bun", cliPath, ...args], {
    env: { ...process.env, MUNKEL_PIPE: pipePath },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { stdout, stderr, exitCode }
}

test("send delivers request and confirms", async () => {
  const app = fakeApp(() => ({ ok: true }))
  const result = await runMunkel(["blue-table-42", "Alex", "hey", "there"], app.socketPath)

  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain("munkeled ✓")
  expect(app.requests).toEqual([
    { action: "send", group: "blue-table-42", to: "Alex", text: "hey there" },
  ])
})

test("channels lists members with connection status", async () => {
  const app = fakeApp(() => ({
    ok: true,
    groups: [
      { code: "blue-table-42", connected: true, members: ["Alex", "Sam"] },
      { code: "green-room-17", connected: false, members: [] },
    ],
  }))
  const result = await runMunkel(["channels"], app.socketPath)

  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain("● blue-table-42  —  Alex, Sam")
  expect(result.stdout).toContain("○ green-room-17  —  no one else online")
  expect(app.requests).toEqual([{ action: "groups" }])
})

test("channels with no channels prints hint", async () => {
  const app = fakeApp(() => ({ ok: true, groups: [] }))
  const result = await runMunkel(["channels"], app.socketPath)

  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain("No channels yet")
})

test("circles and groups stay back-compat aliases for channels", async () => {
  for (const alias of ["circles", "groups"]) {
    const app = fakeApp(() => ({ ok: true, groups: [] }))
    const result = await runMunkel([alias], app.socketPath)

    expect(result.exitCode).toBe(0)
    expect(app.requests).toEqual([{ action: "groups" }])
    stopFakeApp?.()
    stopFakeApp = undefined
  }
})

test("app error is reported on stderr", async () => {
  const app = fakeApp(() => ({ ok: false, error: "Unknown channel: nope" }))
  const result = await runMunkel(["nope", "all", "hi"], app.socketPath)

  expect(result.exitCode).toBe(1)
  expect(result.stderr).toContain("Unknown channel: nope")
})

test("invalid response is rejected", async () => {
  const app = fakeApp(() => undefined)
  const result = await runMunkel(["blue-table-42", "all", "hi"], app.socketPath)

  expect(result.exitCode).toBe(1)
  expect(result.stderr).toContain("No valid response")
})

test("custom socket with no app yields a helpful error (no auto-launch)", async () => {
  // A custom MUNKEL_SOCKET (set by runMunkel) is treated as "point at this
  // server"; the CLI must not try to spawn the installed app.
  const result = await runMunkel(["blue-table-42", "all", "hi"])

  expect(result.exitCode).toBe(1)
  expect(result.stderr).toContain("Munkel app isn't running")
})

test("auto-launches the app when its socket is down", async () => {
  const dir = await mkdtemp(join(tmpdir(), "munkel-cli-launch-"))
  tempDirs.push(dir)
  const socketPath = join(dir, "control.sock")
  const pidFile = join(dir, "fake-app.pid")
  fakeAppPidFiles.push(pidFile)
  const launcher = join(dir, "launcher.ts")
  const fakeAppPath = join(dir, "fake-app.ts")
  await Bun.write(
    fakeAppPath,
    [
      "import { writeFileSync } from 'node:fs'",
      "writeFileSync(process.argv[3], String(process.pid))",
      "const server = Bun.listen({",
      "  unix: process.argv[2],",
      "  socket: {",
      "    data(socket) {",
      '      socket.write(JSON.stringify({ ok: true, groups: [] }) + "\\n")',
      "      socket.end()",
      "    },",
      "  },",
      "})",
      "setTimeout(() => server.stop(true), 5000)",
    ].join("\n"),
  )
  await Bun.write(
    launcher,
    [
      "const child = Bun.spawn({",
      "  cmd: ['bun', process.argv[2], process.argv[3], process.argv[4]],",
      "  stdout: 'ignore',",
      "  stderr: 'ignore',",
      "  detached: true,",
      "})",
      "child.unref()",
    ].join("\n"),
  )

  const proc = Bun.spawn(["bun", cliPath, "channels"], {
    env: {
      ...process.env,
      MUNKEL_SOCKET: socketPath,
      MUNKEL_LAUNCH_CMD: `bun ${launcher} ${fakeAppPath} ${socketPath} ${pidFile}`,
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])

  expect(exitCode).toBe(0)
  expect(stderr).toContain("starting the Munkel app")
  expect(stdout).toContain("No channels yet")
})

test("no arguments prints usage with exit 64", async () => {
  const result = await runMunkel([])

  expect(result.exitCode).toBe(64)
  expect(result.stdout).toContain("munkel <channel> <recipient|all>")
})

test("--help prints usage with exit 0", async () => {
  const result = await runMunkel(["--help"])

  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain("munkel into your friends")
})

test("too few send arguments prints usage error", async () => {
  const result = await runMunkel(["blue-table-42", "Alex"])

  expect(result.exitCode).toBe(64)
  expect(result.stderr).toContain("usage: munkel")
})

test("dm sends a recipient-only request with no channel", async () => {
  const app = fakeApp(() => ({ ok: true }))
  const result = await runMunkel(["dm", "sebil", "deploy", "is", "green"], app.socketPath)

  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain("munkeled ✓")
  expect(app.requests).toEqual([{ action: "send", to: "sebil", text: "deploy is green" }])
})

test("dm with no message is a usage error", async () => {
  const result = await runMunkel(["dm", "sebil"])

  expect(result.exitCode).toBe(64)
  expect(result.stderr).toContain("usage: munkel dm")
})

test("dm rejects a message over MAX_MESSAGE_CHARS", async () => {
  const result = await runMunkel(["dm", "sebil", "x".repeat(MAX_MESSAGE_CHARS + 1)])

  expect(result.exitCode).toBe(64)
  expect(result.stderr).toContain("message too long")
})

test("dm accepts 1500 emoji graphemes even though they are 3000 UTF-16 code units (#51)", async () => {
  const app = fakeApp(() => ({ ok: true }))
  const text = "😀".repeat(1500)
  const result = await runMunkel(["dm", "sebil", text], app.socketPath)

  expect(result.exitCode).toBe(0)
  expect(app.requests).toEqual([{ action: "send", to: "sebil", text }])
})

test("dm rejects a message over MAX_MESSAGE_CHARS counted in emoji graphemes, not UTF-16 code units (#51)", async () => {
  const result = await runMunkel(["dm", "sebil", "😀".repeat(MAX_MESSAGE_CHARS + 1)])

  expect(result.exitCode).toBe(64)
  expect(result.stderr).toContain("message too long")
})

test("image sends a recipient-only request carrying the resolved file path", async () => {
  const app = fakeApp(() => ({ ok: true }))
  const imageFile = join(tmpdir(), `munkel-img-${process.pid}-${Math.random().toString(36).slice(2)}.png`)
  await Bun.write(imageFile, new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
  const result = await runMunkel(["image", "sebil", imageFile], app.socketPath)

  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain("munkeled ✓")
  expect(app.requests).toEqual([{ action: "send", to: "sebil", imagePaths: [imageFile] }])
})

test("image sends multiple paths as an album", async () => {
  const app = fakeApp(() => ({ ok: true }))
  const a = join(tmpdir(), `munkel-img-${process.pid}-${Math.random().toString(36).slice(2)}.png`)
  const b = join(tmpdir(), `munkel-img-${process.pid}-${Math.random().toString(36).slice(2)}.png`)
  await Bun.write(a, new Uint8Array([1]))
  await Bun.write(b, new Uint8Array([2]))
  const result = await runMunkel(["image", "sebil", a, b], app.socketPath)

  expect(result.exitCode).toBe(0)
  expect(app.requests).toEqual([{ action: "send", to: "sebil", imagePaths: [a, b] }])
})

test("image with --caption attaches it as text", async () => {
  const app = fakeApp(() => ({ ok: true }))
  const imageFile = join(tmpdir(), `munkel-img-${process.pid}-${Math.random().toString(36).slice(2)}.png`)
  await Bun.write(imageFile, new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
  const result = await runMunkel(["image", "sebil", imageFile, "--caption", "ship", "it"], app.socketPath)

  expect(result.exitCode).toBe(0)
  expect(app.requests).toEqual([{ action: "send", to: "sebil", imagePaths: [imageFile], text: "ship it" }])
})

test("image with no path is a usage error", async () => {
  const result = await runMunkel(["image", "sebil"])

  expect(result.exitCode).toBe(64)
  expect(result.stderr).toContain("usage: munkel image")
})

test("image with a missing file exits 66 before touching the socket", async () => {
  const missing = join(tmpdir(), `munkel-missing-${process.pid}-${Math.random().toString(36).slice(2)}.png`)
  const result = await runMunkel(["image", "sebil", missing])

  expect(result.exitCode).toBe(66)
  expect(result.stderr).toContain("no such image file")
})

test("an error's candidate channels are printed to stderr", async () => {
  // An ambiguous `dm` recipient comes back with the candidate channels so the
  // single failed call is self-correcting — no follow-up `channels` needed.
  const app = fakeApp(() => ({
    ok: false,
    error: '"sebil" is in blue-table-42, green-room-17 — say `munkel <channel> sebil …`',
    groups: [
      { code: "blue-table-42", connected: true, members: ["Sebastian", "Sam"] },
      { code: "green-room-17", connected: true, members: ["Sebil"] },
    ],
  }))
  const result = await runMunkel(["dm", "sebil", "hi"], app.socketPath)

  expect(result.exitCode).toBe(1)
  expect(result.stderr).toContain("is in blue-table-42")
  expect(result.stderr).toContain("● blue-table-42")
  expect(result.stderr).toContain("● green-room-17")
})

test("channels --json emits machine-readable output", async () => {
  const groups = [
    { code: "blue-table-42", connected: true, members: ["Alex", "Sam"] },
    { code: "green-room-17", connected: false, members: [] },
  ]
  const app = fakeApp(() => ({ ok: true, groups }))
  const result = await runMunkel(["channels", "--json"], app.socketPath)

  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual(groups)
  expect(app.requests).toEqual([{ action: "groups" }])
})

test("a silent app triggers a bounded response timeout", async () => {
  // The app accepts the connection but never replies; the CLI must not hang
  // the caller (and any agent turn driving it) indefinitely.
  const socketPath = join(
    tmpdir(),
    `munkel-silent-${process.pid}-${Math.random().toString(36).slice(2)}.sock`,
  )
  const server = Bun.listen({
    unix: socketPath,
    socket: { data() { /* swallow the request, never respond */ } },
  })
  try {
    const proc = Bun.spawn(["bun", cliPath, "channels"], {
      env: { ...process.env, MUNKEL_SOCKET: socketPath, MUNKEL_RESPONSE_TIMEOUT_MS: "200" },
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stderr, exitCode] = await Promise.all([
      new Response(proc.stderr).text(),
      proc.exited,
    ])

    expect(exitCode).toBe(75)
    expect(stderr).toContain("never replied")
  } finally {
    server.stop(true)
  }
})

// MUNKEL_PIPE exercises the Windows named-pipe code path. The fake app
// uses `createControlServer` (node:net), which on macOS/Linux binds a
// Unix-domain-socket path and on Windows binds a named pipe. The CLI's
// control client uses `createControlClient` from the same module, so the
// round-trip is the production code path on every platform.
test("circles over MUNKEL_PIPE works the same as the Unix socket", async () => {
  const app = await fakePipeApp(() => ({
    ok: true,
    groups: [
      { code: "blue-table-42", connected: true, members: ["Alex", "Sam"] },
      { code: "kaffee", connected: false, members: [] },
    ],
  })).pending

  const result = await runMunkelPipe(["circles"], app.pipePath)
  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain("● blue-table-42  —  Alex, Sam")
  expect(result.stdout).toContain("○ kaffee  —  no one else online")
  expect(app.requests).toEqual([{ action: "groups" }])
})

test("send over MUNKEL_PIPE delivers the request as JSON", async () => {
  const app = await fakePipeApp(() => ({ ok: true })).pending

  const result = await runMunkelPipe(
    ["blue-table-42", "Alex", "deploy", "is", "green"],
    app.pipePath,
  )
  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain("munkeled ✓")
  expect(app.requests).toEqual([
    { action: "send", group: "blue-table-42", to: "Alex", text: "deploy is green" },
  ])
})

test("dm over MUNKEL_PIPE resolves across circles (recipient-only)", async () => {
  const app = await fakePipeApp(() => ({ ok: true })).pending

  const result = await runMunkelPipe(["dm", "sebil", "hi"], app.pipePath)
  expect(result.exitCode).toBe(0)
  expect(app.requests).toEqual([{ action: "send", to: "sebil", text: "hi" }])
})

test("image over MUNKEL_PIPE carries the resolved path", async () => {
  const app = await fakePipeApp(() => ({ ok: true })).pending

  const imageFile = join(
    tmpdir(),
    `munkel-pipe-img-${process.pid}-${Math.random().toString(36).slice(2)}.png`,
  )
  await Bun.write(imageFile, new Uint8Array([0x89, 0x50, 0x4e, 0x47]))

  const result = await runMunkelPipe(["image", "sebil", imageFile], app.pipePath)
  expect(result.exitCode).toBe(0)
  expect(app.requests).toEqual([{ action: "send", to: "sebil", imagePaths: [imageFile] }])
})

test("MUNKEL_PIPE with no app yields the same no-launch error as MUNKEL_SOCKET", async () => {
  // Explicit MUNKEL_PIPE must NOT auto-launch: the user pointed at a
  // specific pipe and there is no app there. The CLI must surface a
  // clear error and exit 1 — never spawn a new app.
  const result = await runMunkelPipe(["circles"], "/nonexistent/control.pipe")

  expect(result.exitCode).toBe(1)
  expect(result.stderr).toContain("Munkel app isn't running")
})

test("image over MUNKEL_PIPE rejects unsupported file formats", async () => {
  const app = await fakePipeApp(() => ({ ok: true })).pending

  const textFile = join(tmpdir(), `munkel-pipe-txt-${process.pid}-${Math.random().toString(36).slice(2)}.txt`)
  await Bun.write(textFile, "not an image")

  const result = await runMunkelPipe(["image", "sebil", textFile], app.pipePath)

  expect(result.exitCode).toBe(64)
  expect(result.stderr).toContain("unsupported image format")
  expect(result.stderr).toContain(".txt")
  expect(app.requests).toEqual([])
})

test("image over MUNKEL_PIPE rejects more than 8 images", async () => {
  const app = await fakePipeApp(() => ({ ok: true })).pending

  const paths: string[] = []
  for (let i = 0; i < 9; i++) {
    const p = join(
      tmpdir(),
      `munkel-pipe-img-${process.pid}-${i}-${Math.random().toString(36).slice(2)}.png`,
    )
    await Bun.write(p, new Uint8Array([i]))
    paths.push(p)
  }

  const result = await runMunkelPipe(["image", "sebil", ...paths], app.pipePath)

  expect(result.exitCode).toBe(64)
  expect(result.stderr).toContain("too many images")
  expect(result.stderr).toContain("9 > 8")
  expect(app.requests).toEqual([])
})

test("image over MUNKEL_PIPE accepts -c as caption shorthand", async () => {
  const app = await fakePipeApp(() => ({ ok: true })).pending

  const imageFile = join(
    tmpdir(),
    `munkel-pipe-img-${process.pid}-${Math.random().toString(36).slice(2)}.png`,
  )
  await Bun.write(imageFile, new Uint8Array([0x89, 0x50, 0x4e, 0x47]))

  const result = await runMunkelPipe(["image", "sebil", imageFile, "-c", "hello world"], app.pipePath)

  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain("munkeled ✓")
  expect(app.requests).toEqual([
    { action: "send", to: "sebil", imagePaths: [imageFile], text: "hello world" },
  ])
})

test("image --caption clamps text over MAX_MESSAGE_CHARS instead of rejecting", async () => {
  const app = await fakePipeApp(() => ({ ok: true })).pending
  const dir = await mkdtemp(join(tmpdir(), "munkel-cli-clamp-"))
  tempDirs.push(dir)
  const imageFile = join(dir, "shot.png")
  await Bun.write(imageFile, new Uint8Array([0x89, 0x50, 0x4e, 0x47]))

  const overlongCaption = "😀".repeat(MAX_MESSAGE_CHARS + 5)
  const result = await runMunkelPipe(
    ["image", "sebil", imageFile, "--caption", overlongCaption],
    app.pipePath,
  )

  expect(result.exitCode).toBe(0)
  expect(result.stdout).toContain("munkeled ✓")
  const sent = app.requests[0] as { text?: string }
  expect(sent.text).toBe("😀".repeat(MAX_MESSAGE_CHARS))
})

test("waitForTransport probes pipe server brought up by launchApp", async () => {
  const dir = await mkdtemp(join(tmpdir(), "munkel-cli-probe-"))
  tempDirs.push(dir)
  const pipePath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\munkel-cli-probe-${process.pid}-${Math.random().toString(36).slice(2)}`
      : join(dir, "control.sock")
  const launcherPath = join(dir, "launcher.ts")
  const fakeAppPath = join(dir, "fake-app.ts")
  const pidFile = join(dir, "fake-app.pid")
  fakeAppPidFiles.push(pidFile)
  const transportUrl = new URL("../../../packages/shared-wire/src/transport.ts", import.meta.url).href

  await Bun.write(
    fakeAppPath,
    [
      "import { writeFileSync } from 'node:fs'",
      `import { createControlServer } from ${JSON.stringify(transportUrl)}`,
      "writeFileSync(process.argv[3], String(process.pid))",
      "let server",
      "server = await createControlServer(process.argv[2], async () => {",
      "  setImmediate(() => { void server.close().then(() => process.exit(0)) })",
      "  return { ok: true, groups: [] }",
      "})",
      "setTimeout(() => process.exit(0), 5000).unref()",
    ].join("\n"),
  )
  await Bun.write(
    launcherPath,
    [
      "const child = Bun.spawn({",
      "  cmd: ['bun', process.argv[2], process.argv[3], process.argv[4]],",
      "  stdout: 'ignore',",
      "  stderr: 'ignore',",
      "  detached: true,",
      "})",
      "child.unref()",
    ].join("\n"),
  )

  const env = { ...process.env }
  delete env.MUNKEL_SOCKET
  env.MUNKEL_PIPE = pipePath
  env.MUNKEL_LAUNCH_CMD = `bun ${launcherPath} ${fakeAppPath} ${pipePath} ${pidFile}`

  const proc = Bun.spawn(["bun", cliPath, "channels"], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])

  expect(exitCode).toBe(0)
  expect(stderr).toContain("starting the Munkel app")
  expect(stdout).toContain("No channels yet")
})

test.if(process.platform === "win32")(
  "re-reads readControlPipeName dynamically across launchApp cold start when MUNKEL_PIPE is unset",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "munkel-cli-coldstart-"))
    tempDirs.push(dir)
    const pipePath = `\\\\.\\pipe\\munkel-cli-coldstart-${process.pid}-${Math.random().toString(36).slice(2)}`
    const launcherPath = join(dir, "launcher.ts")
    const fakeAppPath = join(dir, "fake-app.ts")
    const pidFile = join(dir, "fake-app.pid")
    fakeAppPidFiles.push(pidFile)
    const transportUrl = new URL("../../../packages/shared-wire/src/transport.ts", import.meta.url).href
    const controlUrl = new URL("../../../packages/shared-wire/src/control.ts", import.meta.url).href

    await Bun.write(
      fakeAppPath,
      [
        "import { writeFileSync } from 'node:fs'",
        `import { createControlServer } from ${JSON.stringify(transportUrl)}`,
        `import { writeControlPipeName } from ${JSON.stringify(controlUrl)}`,
        "writeFileSync(process.argv[3], String(process.pid))",
        "let server",
        "server = await createControlServer(process.argv[2], async () => {",
        "  setImmediate(() => { void server.close().then(() => process.exit(0)) })",
        "  return { ok: true, groups: [{ code: 'blue-table-42', connected: true, members: ['Alex'] }] }",
        "})",
        "writeControlPipeName(process.argv[2])",
        "setTimeout(() => process.exit(0), 5000).unref()",
      ].join("\n"),
    )
    await Bun.write(
      launcherPath,
      [
        "const child = Bun.spawn({",
        "  cmd: ['bun', process.argv[2], process.argv[3], process.argv[4]],",
        "  stdout: 'ignore',",
        "  stderr: 'ignore',",
        "  detached: true,",
        "})",
        "child.unref()",
      ].join("\n"),
    )

    const env = { ...process.env }
    delete env.MUNKEL_SOCKET
    delete env.MUNKEL_PIPE
    env.LOCALAPPDATA = dir
    env.MUNKEL_LAUNCH_CMD = `bun ${launcherPath} ${fakeAppPath} ${pipePath} ${pidFile}`

    const proc = Bun.spawn(["bun", cliPath, "channels"], {
      env,
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])

    expect(exitCode).toBe(0)
    expect(stderr).toContain("starting the Munkel app")
    expect(stdout).toContain("blue-table-42")
  },
)

test("MUNKEL_PIPE surfaces invalid JSON instead of triggering auto-launch", async () => {
  const dir = await mkdtemp(join(tmpdir(), "munkel-cli-badjson-"))
  tempDirs.push(dir)
  const pipePath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\munkel-cli-badjson-${process.pid}-${Math.random().toString(36).slice(2)}`
      : join(dir, "control.sock")

  const server = net.createServer((socket) => {
    socket.on("data", () => {
      socket.write("not-valid-json\n")
      socket.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(pipePath, resolve))
  stopFakeApp = () => {
    server.close()
  }

  const env = { ...process.env }
  delete env.MUNKEL_SOCKET
  env.MUNKEL_PIPE = pipePath
  env.MUNKEL_LAUNCH_CMD = "exit 99"

  const proc = Bun.spawn(["bun", cliPath, "channels"], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])

  expect(exitCode).toBe(1)
  expect(stderr).toContain("No valid response from the app")
  expect(stderr).not.toContain("starting the Munkel app")
  expect(stdout).toBe("")
})

test.if(process.platform === "win32")(
  "Windows launchApp spawns %LOCALAPPDATA%\\Programs\\@munkelwindows\\Munkel.exe detached without awaiting exit",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "munkel-cli-win-launch-"))
    tempDirs.push(dir)
    const pipePath = `\\\\.\\pipe\\munkel-cli-win-launch-${process.pid}-${Math.random().toString(36).slice(2)}`
    const pidFile = join(dir, "fake-app.pid")
    fakeAppPidFiles.push(pidFile)
    const fakeAppSrc = join(dir, "fake-munkel.ts")
    const exeDir = join(dir, "Programs", "@munkelwindows")
    await mkdir(exeDir, { recursive: true })
    const exePath = join(exeDir, "Munkel.exe")
    const transportPath = fileURLToPath(new URL("../../../packages/shared-wire/src/transport.ts", import.meta.url))
    const controlPath = fileURLToPath(new URL("../../../packages/shared-wire/src/control.ts", import.meta.url))

    await Bun.write(
      fakeAppSrc,
      [
        "import { writeFileSync } from 'node:fs'",
        `import { createControlServer } from ${JSON.stringify(transportPath)}`,
        `import { writeControlPipeName } from ${JSON.stringify(controlPath)}`,
        `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))`,
        "const keepAlive = setInterval(() => {}, 1000)",
        `await createControlServer(${JSON.stringify(pipePath)}, async () => {`,
        "  return { ok: true, groups: [{ code: 'green-room-7', connected: true, members: ['Sam'] }] }",
        "})",
        `writeControlPipeName(${JSON.stringify(pipePath)})`,
        "void keepAlive",
      ].join("\n"),
    )

    const compileProc = Bun.spawn(["bun", "build", "--compile", fakeAppSrc, "--outfile", exePath], {
      stdout: "pipe",
      stderr: "pipe",
    })
    const compileExit = await compileProc.exited
    expect(compileExit).toBe(0)

    const env = { ...process.env }
    delete env.MUNKEL_SOCKET
    delete env.MUNKEL_PIPE
    delete env.MUNKEL_LAUNCH_CMD
    delete env.MUNKEL_EXE
    env.LOCALAPPDATA = dir

    const proc = Bun.spawn(["bun", cliPath, "channels"], {
      env,
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])

    expect(exitCode).toBe(0)
    expect(stderr).toContain("starting the Munkel app")
    expect(stdout).toContain("green-room-7")
  },
)

test.if(process.platform === "win32")(
  "Windows launchApp surfaces spawn error when MUNKEL_EXE does not exist",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "munkel-cli-win-missing-"))
    tempDirs.push(dir)

    const env = { ...process.env }
    delete env.MUNKEL_SOCKET
    delete env.MUNKEL_PIPE
    delete env.MUNKEL_LAUNCH_CMD
    env.LOCALAPPDATA = dir
    env.MUNKEL_EXE = join(dir, "does-not-exist", "Munkel.exe")

    const proc = Bun.spawn(["bun", cliPath, "channels"], {
      env,
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])

    expect(exitCode).toBe(1)
    expect(stderr).toContain("couldn't start the Munkel app")
    expect(stderr).toContain("MUNKEL_EXE")
    expect(stdout).toBe("")
  },
)

test("MUNKEL_PIPE fails without relaunching or retrying when server closes after reading request (S2)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "munkel-cli-s2-"))
  tempDirs.push(dir)
  const pipePath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\munkel-cli-s2-${process.pid}-${Math.random().toString(36).slice(2)}`
      : join(dir, "control.sock")

  const requests: unknown[] = []
  const server = net.createServer((socket) => {
    let buf = ""
    socket.on("data", (chunk) => {
      buf += chunk.toString()
      const idx = buf.indexOf("\n")
      if (idx !== -1) {
        requests.push(JSON.parse(buf.slice(0, idx)))
        socket.end()
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(pipePath, resolve))
  stopFakeApp = () => {
    server.close()
  }

  const env = { ...process.env }
  delete env.MUNKEL_SOCKET
  env.MUNKEL_PIPE = pipePath
  env.MUNKEL_LAUNCH_CMD = "exit 99"

  const proc = Bun.spawn(["bun", cliPath, "dm", "sebil", "hello"], {
    env,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])

  expect(requests).toHaveLength(1)
  expect(exitCode).toBe(1)
  expect(stderr).toContain("No valid response from the app")
  expect(stderr).not.toContain("starting the Munkel app")
  expect(stdout).toBe("")
})
