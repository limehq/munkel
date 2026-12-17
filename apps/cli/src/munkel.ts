#!/usr/bin/env bun

import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { basename, join, resolve as resolvePath } from "node:path"
import { getControlPipePath, readControlPipeName, type ControlGroupInfo, type ControlRequest, type ControlResponse } from "@munkel/shared-wire/control"
import { createControlClient, probeControlPipe, type ControlClient } from "@munkel/shared-wire/transport"
import { MAX_MESSAGE_CHARS, clampMessageText } from "@munkel/shared-wire/message-limits"

const devMode =
  process.env.MUNKEL_DEV === "1" || basename(process.execPath).startsWith("munkel-dev")

const isWindows = process.platform === "win32"
const explicitPipe = process.env.MUNKEL_PIPE
const explicitSocket = process.env.MUNKEL_SOCKET
const usePipe = explicitSocket === undefined && (explicitPipe !== undefined || isWindows)
const socketPath = usePipe
  ? null
  : (process.env.MUNKEL_SOCKET ??
    join(
      homedir(),
      "Library",
      "Application Support",
      devMode ? "Munkel Dev" : "Munkel",
      "control.sock",
    ))

function resolvePipePath(): string | null {
  if (explicitPipe !== undefined) return explicitPipe
  return isWindows ? readControlPipeName() : null
}

function fail(message: string, code = 1): never {
  console.error(`munkel: ${message}`)
  process.exit(code)
}

const SUPPORTED_IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp", ".avif", ".heic", ".heif"]

const MAX_IMAGES = 8

function joinMessage(parts: string[]): string {
  const text = parts.join(" ")
  if (clampMessageText(text) !== text) {
    fail(`message too long (max ${MAX_MESSAGE_CHARS} characters)`, 64)
  }
  return text
}

function formatGroup(group: ControlGroupInfo): string {
  const status = group.connected ? "●" : "○"
  const members = group.members.length === 0 ? "no one else online" : group.members.join(", ")
  return `${status} ${group.code}  —  ${members}`
}

declare const MUNKEL_BUILD_VERSION: string
const version = typeof MUNKEL_BUILD_VERSION === "string" ? MUNKEL_BUILD_VERSION : "0.0.0-dev"

const usage = `munkel — munkel into your friends' notches

  munkel dm <recipient> <message…>                Notify one person (resolved across channels)
  munkel image <recipient> <path…> [--caption <t>] Send image(s) (optional shared caption)
  munkel <channel> <recipient|all> <message…>     Send within a channel, or broadcast with 'all'
  munkel channels [--json]                        Show your channels & members

Examples:
  munkel dm sebil "deploy is green"
  munkel image sebil ~/Desktop/a.png ~/Desktop/b.png --caption "two shots"
  munkel blue-table-42 Alex hey
  munkel blue-table-42 all "coffee?"

Exit codes: 0 ok · 64 usage · 66 no such file · 75 app didn't reply · 1 other failure
MUNKEL_SOCKET overrides the Unix control socket (macOS).
MUNKEL_PIPE   overrides the named-pipe address (Windows).
MUNKEL_DEV=1  targets the dev app.
MUNKEL_LAUNCH_CMD overrides the launch command (used by tests).
MUNKEL_EXE    overrides the Windows .exe path to start the app.`

const args = process.argv.slice(2)

if (args.length === 0 || ["-h", "--help", "help"].includes(args[0])) {
  console.log(usage)
  process.exit(args.length === 0 ? 64 : 0)
}

if (["-v", "--version", "version"].includes(args[0])) {
  console.log(version)
  process.exit(0)
}

let request: ControlRequest
let jsonOutput = false
if (args[0] === "channels" || args[0] === "circles" || args[0] === "groups") {
  request = { action: "groups" }
  jsonOutput = args.includes("--json")
} else if (args[0] === "dm") {
  if (args.length < 3) {
    fail("usage: munkel dm <recipient> <message…>", 64)
  }
  request = { action: "send", to: args[1], text: joinMessage(args.slice(2)) }
} else if (args[0] === "image") {
  const usageImage = "usage: munkel image <recipient> <path…> [--caption <text>]"
  if (args.length < 3) {
    fail(usageImage, 64)
  }
  const rest = args.slice(2)
  let caption: string | undefined
  const rawPaths: string[] = []
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--caption" || rest[i] === "-c") {
      caption = rest.slice(i + 1).join(" ")
      break
    }
    rawPaths.push(rest[i])
  }
  if (rawPaths.length === 0) {
    fail(usageImage, 64)
  }
  if (rawPaths.length > MAX_IMAGES) {
    fail(`too many images (${rawPaths.length} > ${MAX_IMAGES})`, 64)
  }
  const imagePaths: string[] = []
  for (const raw of rawPaths) {
    const dot = raw.lastIndexOf(".")
    const ext = dot === -1 ? "" : raw.slice(dot).toLowerCase()
    if (!SUPPORTED_IMAGE_EXTENSIONS.includes(ext)) {
      fail(
        `unsupported image format: ${ext || "(none)"} — supported: ${SUPPORTED_IMAGE_EXTENSIONS.join(", ")}`,
        64,
      )
    }
    const abs = resolvePath(raw)
    if (!(await Bun.file(abs).exists())) {
      fail(`no such image file: ${abs}`, 66)
    }
    imagePaths.push(abs)
  }
  const clampedCaption = caption !== undefined ? clampMessageText(caption) : undefined
  request = { action: "send", to: args[1], imagePaths, ...(clampedCaption ? { text: clampedCaption } : {}) }
} else {
  if (args.length < 3) {
    fail("usage: munkel <channel> <recipient|all> <message…>", 64)
  }
  request = {
    action: "send",
    group: args[0],
    to: args[1],
    text: joinMessage(args.slice(2)),
  }
}

const parsedTimeout = Number(process.env.MUNKEL_RESPONSE_TIMEOUT_MS)
const responseTimeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 4000

function responseTimeout(): Promise<never> {
  return new Promise((_, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), responseTimeoutMs)
    void t.unref?.()
  })
}

async function sendOverPipe(path: string, req: ControlRequest): Promise<ControlResponse> {
  let client: ControlClient | null = null
  try {
    client = await createControlClient(path)
    return await Promise.race([client.request(req), responseTimeout()])
  } finally {
    await client?.close()
  }
}

type UnixSocketConnection = {
  socket: Bun.Socket<unknown>
  firstLine: Promise<string>
}

function connectUnixSocket(): Promise<UnixSocketConnection | null> {
  const { promise: firstLine, resolve: resolveFirstLine } = Promise.withResolvers<string>()
  let received = ""

  function feed(text: string) {
    received += text
    const newline = received.indexOf("\n")
    if (newline !== -1) {
      resolveFirstLine(received.slice(0, newline))
    }
  }

  return Bun.connect({
    unix: socketPath as string,
    socket: {
      data(_socket, data) {
        feed(data.toString())
      },
      close() {
        resolveFirstLine(received)
      },
      error() {
        resolveFirstLine(received)
      },
    },
  })
    .then((socket) => ({ socket, firstLine }))
    .catch(() => null)
}

async function openAndSend(req: ControlRequest): Promise<ControlResponse | null> {
  if (usePipe) {
    const currentPipe = resolvePipePath()
    if (!currentPipe) return null
    try {
      return await sendOverPipe(currentPipe, req)
    } catch (err) {
      if (err instanceof Error && err.message === "timeout") throw err
      if (err instanceof SyntaxError || (err instanceof Error && err.cause instanceof SyntaxError)) {
        throw err
      }
      return null
    }
  }
  const conn = await connectUnixSocket()
  if (!conn) return null
  conn.socket.write(JSON.stringify(req) + "\n")
  try {
    return JSON.parse(await Promise.race([conn.firstLine, responseTimeout()]))
  } finally {
    conn.socket.end()
  }
}

function resolveWindowsExe(): string {
  const explicitExe = process.env.MUNKEL_EXE?.trim()
  if (explicitExe) return explicitExe
  const localAppData = process.env.LOCALAPPDATA?.trim()
  if (localAppData) {
    const installed = join(localAppData, "Programs", "Munkel", "Munkel.exe")
    if (existsSync(installed)) return installed
  }
  return "Munkel.exe"
}

async function launchApp(): Promise<void> {
  const override = process.env.MUNKEL_LAUNCH_CMD
  if (!override && isWindows) {
    const exe = resolveWindowsExe()
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(exe, [], { detached: true, stdio: "ignore" })
        child.once("spawn", () => {
          child.unref()
          resolve()
        })
        child.once("error", reject)
      })
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      fail(
        `couldn't start the Munkel app${detail ? ` (${detail})` : ""} — install it from the Munkel release page or set MUNKEL_EXE`,
      )
    }
    return
  }
  let command: string[]
  if (override) {
    if (isWindows) {
      command = ["cmd", "/c", override]
    } else {
      command = ["sh", "-c", override]
    }
  } else {
    const bundleId = devMode ? "dev.uq.munkel.debug" : "dev.uq.munkel"
    command = ["open", "-g", "-b", bundleId]
  }
  const proc = Bun.spawn(command, { stdout: "ignore", stderr: "pipe" })
  if ((await proc.exited) !== 0) {
    const detail = (await new Response(proc.stderr).text()).trim()
    const installHint = isWindows
      ? " — install it from the Munkel release page or set MUNKEL_EXE"
      : " — install it with: brew install limehq/tap/munkel"
    fail(`couldn't start the Munkel app${detail ? ` (${detail})` : ""}${installHint}`)
  }
}

function shouldAutoLaunch(): boolean {
  if (usePipe) {
    return process.env.MUNKEL_PIPE === undefined || process.env.MUNKEL_LAUNCH_CMD !== undefined
  }
  return process.env.MUNKEL_SOCKET === undefined || process.env.MUNKEL_LAUNCH_CMD !== undefined
}

function probeUnixSocket(): Promise<boolean> {
  return Bun.connect({
    unix: socketPath as string,
    socket: {
      data() {},
      close() {},
      error() {},
    },
  })
    .then((socket) => {
      socket.end()
      return true
    })
    .catch(() => false)
}

async function waitForTransport(timeoutMs = 8000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (usePipe) {
      const resolvedPipe = resolvePipePath()
      if (resolvedPipe && (await probeControlPipe(resolvedPipe))) {
        return true
      }
    } else if (await probeUnixSocket()) {
      return true
    }
    if (Date.now() >= deadline) return false
    await Bun.sleep(intervalMs)
  }
}

let response: ControlResponse | null = null
try {
  response = await openAndSend(request)
} catch (error) {
  if (error instanceof Error && error.message === "timeout") {
    fail("the Munkel app accepted the connection but never replied — it may be busy; try again", 75)
  }
  fail("No valid response from the app")
}
if (!response) {
  if (!shouldAutoLaunch()) {
    const address = usePipe ? (resolvePipePath() ?? getControlPipePath()) : (socketPath as string)
    fail(`Munkel app isn't running — start it first (${usePipe ? "pipe-name file" : "socket"}: ${address})`)
  }
  console.error("munkel: starting the Munkel app…")
  await launchApp()
  if (!(await waitForTransport())) {
    fail(`started the Munkel app but its ${usePipe ? "control pipe" : "control socket"} never came up`)
  }
  try {
    response = await openAndSend(request)
  } catch (error) {
    if (error instanceof Error && error.message === "timeout") {
      fail("the Munkel app accepted the connection but never replied — it may be busy; try again", 75)
    }
    fail("No valid response from the app")
  }
}
if (!response) {
  fail("No valid response from the app")
}

if (!response.ok) {
  for (const group of response.groups ?? []) {
    console.error(`  ${formatGroup(group)}`)
  }
  if (response.warning) {
    console.error(response.warning)
  }
  fail(response.error ?? "Unknown error")
}

if (response.warning) {
  console.error(response.warning)
}

if (jsonOutput) {
  console.log(JSON.stringify(response.groups ?? []))
  process.exit(0)
}

if (response.groups) {
  if (response.groups.length === 0) {
    console.log("No channels yet — create one in the Munkel app")
  }
  for (const group of response.groups) {
    console.log(formatGroup(group))
  }
} else {
  console.log("munkeled ✓")
}
process.exit(0)
