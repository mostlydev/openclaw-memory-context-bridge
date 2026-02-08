import { appendFileSync, existsSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import type { OpenClawPluginApi } from "openclaw/plugin-sdk"
import type { ContextBridgeConfig } from "./config.ts"

type PluginHookAgentEndEvent = {
	messages: unknown[]
	success: boolean
	error?: string
	durationMs?: number
}

type PluginHookAgentContext = {
	agentId?: string
	sessionKey?: string
	workspaceDir?: string
	messageProvider?: string
}

function shouldCapture(text: string, triggers: RegExp[]): boolean {
	if (text.length < 10 || text.length > 500) return false

	// Skip injected context from this plugin or memory-lancedb
	if (text.includes("<memory-context>") || text.includes("<relevant-memories>")) return false

	// Skip system-generated XML content
	if (text.startsWith("<") && text.includes("</")) return false

	// Skip markdown-heavy assistant responses
	if (text.includes("**") && text.includes("\n-")) return false

	// Skip emoji-heavy content
	const emojiCount = (text.match(/[\u{1F300}-\u{1F9FF}]/gu) || []).length
	if (emojiCount > 3) return false

	return triggers.some((r) => r.test(text))
}

function formatTimestamp(): string {
	return new Date().toISOString().replace("T", " ").slice(0, 19)
}

function todayDateString(): string {
	const d = new Date()
	const y = d.getFullYear()
	const m = String(d.getMonth() + 1).padStart(2, "0")
	const day = String(d.getDate()).padStart(2, "0")
	return `${y}-${m}-${day}`
}

function ensureMemoryDir(workspaceDir: string): string {
	const memoryDir = join(workspaceDir, "memory")
	if (!existsSync(memoryDir)) {
		mkdirSync(memoryDir, { recursive: true })
	}
	return memoryDir
}

function appendToDaily(workspaceDir: string, entries: string[]) {
	const memoryDir = ensureMemoryDir(workspaceDir)
	const filename = `${todayDateString()}.md`
	const filepath = join(memoryDir, filename)

	const isNew = !existsSync(filepath)
	let content = ""

	if (isNew) {
		content += `# Daily Notes - ${todayDateString()}\n\n`
	}

	for (const entry of entries) {
		content += `- [${formatTimestamp()}] ${entry}\n`
	}

	appendFileSync(filepath, content, "utf-8")
}

export function buildCaptureHandler(api: OpenClawPluginApi, cfg: ContextBridgeConfig) {
	return async (event: PluginHookAgentEndEvent, ctx: PluginHookAgentContext): Promise<void> => {
		if (!event.success || !event.messages || event.messages.length === 0) return
		if (!ctx.workspaceDir) return

		try {
			const texts: string[] = []

			for (const msg of event.messages) {
				if (!msg || typeof msg !== "object") continue
				const m = msg as Record<string, unknown>
				if (m.role !== "user" && m.role !== "assistant") continue

				if (typeof m.content === "string") {
					texts.push(m.content)
				} else if (Array.isArray(m.content)) {
					for (const block of m.content) {
						if (
							block &&
							typeof block === "object" &&
							"type" in block &&
							(block as Record<string, unknown>).type === "text" &&
							"text" in block &&
							typeof (block as Record<string, unknown>).text === "string"
						) {
							texts.push((block as Record<string, unknown>).text as string)
						}
					}
				}
			}

			const toCapture = texts.filter((t) => shouldCapture(t, cfg.captureTriggers))
			if (toCapture.length === 0) return

			const entries = toCapture.slice(0, cfg.captureMax)
			appendToDaily(ctx.workspaceDir, entries)

			api.logger.info?.(
				`memory-context-bridge: captured ${entries.length} facts to memory/${todayDateString()}.md`,
			)
		} catch (err) {
			api.logger.warn?.(`memory-context-bridge: capture failed: ${String(err)}`)
		}
	}
}
