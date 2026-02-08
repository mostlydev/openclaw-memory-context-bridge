import type { OpenClawPluginApi } from "openclaw/plugin-sdk"
import type { ContextBridgeConfig } from "./config.ts"

type PluginHookBeforeAgentStartEvent = {
	prompt: string
	messages?: unknown[]
}

type PluginHookAgentContext = {
	agentId?: string
	sessionKey?: string
	workspaceDir?: string
	messageProvider?: string
}

/**
 * Per-session dedup tracking.
 * Maps sessionKey -> Set of chunk fingerprints already injected.
 */
const injectedChunks = new Map<string, Set<string>>()

/** Simple fingerprint: first 120 chars, lowercased, trimmed. */
function fingerprint(text: string): string {
	return text.slice(0, 120).toLowerCase().trim()
}

/** Reset dedup set for a session (called on session_start / after_compaction). */
export function resetSession(sessionKey: string) {
	injectedChunks.delete(sessionKey)
}

/** Mark a session as "needs seeding" after compaction/reset. */
const needsSeeding = new Set<string>()

export function markNeedsSeeding(sessionKey: string) {
	needsSeeding.add(sessionKey)
	resetSession(sessionKey)
}

function getOrCreateChunkSet(sessionKey: string): Set<string> {
	let set = injectedChunks.get(sessionKey)
	if (!set) {
		set = new Set()
		injectedChunks.set(sessionKey, set)
	}
	return set
}

/**
 * Extract text snippets from the memory search tool result.
 * The tool returns JSON: {"results": [{path, score, snippet, ...}], "provider": "qmd", ...}
 * We extract the snippet text from each result.
 * Falls back to line-based parsing for non-JSON formats.
 */
function parseSearchResults(resultText: string): string[] {
	// Try JSON format first (OpenClaw memory_search tool returns this)
	try {
		const parsed = JSON.parse(resultText)
		if (parsed && Array.isArray(parsed.results)) {
			const snippets: string[] = []
			for (const result of parsed.results) {
				if (result && typeof result === "object") {
					const r = result as Record<string, unknown>
					// Use snippet field, fall back to content
					const text = (r.snippet ?? r.content ?? r.text) as string | undefined
					if (typeof text === "string" && text.length > 0) {
						// Include path context if available
						const path = r.path as string | undefined
						const prefix = path ? `[${path}] ` : ""
						snippets.push(`${prefix}${text.trim()}`)
					}
				}
			}
			return snippets
		}
	} catch {
		// Not JSON, fall through to line-based parsing
	}

	// Fallback: line-based parsing for numbered/bulleted lists
	const lines = resultText.split("\n").filter((l) => l.trim().length > 0)
	const snippets: string[] = []
	for (const line of lines) {
		const match = line.match(/^\d+\.\s+(.+)$/) || line.match(/^-\s+(.+)$/)
		if (match) {
			snippets.push(match[1].trim())
		}
	}
	return snippets
}

export function buildRecallHandler(api: OpenClawPluginApi, cfg: ContextBridgeConfig) {
	return async (
		event: PluginHookBeforeAgentStartEvent,
		ctx: PluginHookAgentContext,
	): Promise<{ prependContext: string } | undefined> => {
		const sessionKey = ctx.sessionKey ?? "unknown"

		if (!event.prompt || event.prompt.length < 5) {
			return
		}

		try {
			const tool = api.runtime.tools.createMemorySearchTool({
				config: api.config,
				agentSessionKey: ctx.sessionKey,
			})

			if (!tool) {
				api.logger.warn?.(
					"memory-context-bridge: memory search tool unavailable (is memory-core enabled?)",
				)
				return
			}

			const chunkSet = getOrCreateChunkSet(sessionKey)
			const allSnippets: string[] = []

			// Seed mode: on first message after session reset/compaction,
			// also search with recent conversation messages for broader recall
			if (needsSeeding.has(sessionKey) && event.messages && event.messages.length > 0) {
				needsSeeding.delete(sessionKey)

				const recentTexts = extractRecentTexts(event.messages, 20)
				const seedQueries = pickSeedQueries(recentTexts, 3)
				api.logger.info?.(`memory-context-bridge: seed mode, ${seedQueries.length} seed queries`)

				for (const query of seedQueries) {
					const result = await tool.execute("seed-recall", { query, maxResults: cfg.recallLimit })
					const text = extractResultText(result)
					if (text) {
						allSnippets.push(...parseSearchResults(text))
					}
				}
			}

			// Per-message recall: always search with the current prompt
			const result = await tool.execute("msg-recall", {
				query: event.prompt,
				maxResults: cfg.recallLimit,
			})
			const text = extractResultText(result)
			if (text) {
				allSnippets.push(...parseSearchResults(text))
			}

			// Deduplicate against previously injected chunks
			const newSnippets: string[] = []
			for (const snippet of allSnippets) {
				const fp = fingerprint(snippet)
				if (!chunkSet.has(fp)) {
					chunkSet.add(fp)
					newSnippets.push(snippet)
				}
			}

			if (newSnippets.length === 0) {
				return
			}

			const memoryBlock = newSnippets.map((s) => `- ${s}`).join("\n")

			api.logger.info?.(
				`memory-context-bridge: injecting ${newSnippets.length} memory chunks into context`,
			)

			return {
				prependContext: `<memory-context>\nRelevant memories from previous sessions:\n${memoryBlock}\n</memory-context>`,
			}
		} catch (err) {
			api.logger.warn?.(`memory-context-bridge: recall failed: ${String(err)}`)
		}
	}
}

/** Extract text content from an AgentToolResult. */
function extractResultText(result: unknown): string | null {
	if (!result || typeof result !== "object") return null
	const r = result as Record<string, unknown>
	if (!Array.isArray(r.content)) return null
	for (const block of r.content) {
		if (
			block &&
			typeof block === "object" &&
			"type" in block &&
			(block as Record<string, unknown>).type === "text" &&
			"text" in block
		) {
			return (block as Record<string, unknown>).text as string
		}
	}
	return null
}

/** Extract recent text messages from the conversation history. */
function extractRecentTexts(messages: unknown[], max: number): string[] {
	const texts: string[] = []
	// Walk backwards to get the most recent messages
	for (let i = messages.length - 1; i >= 0 && texts.length < max; i--) {
		const msg = messages[i]
		if (!msg || typeof msg !== "object") continue
		const m = msg as Record<string, unknown>
		if (m.role !== "user" && m.role !== "assistant") continue

		if (typeof m.content === "string" && m.content.length > 10) {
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
					const t = (block as Record<string, unknown>).text as string
					if (t.length > 10) texts.push(t)
				}
			}
		}
	}
	return texts.reverse()
}

/**
 * Pick diverse seed queries from recent texts.
 * Takes the first, middle, and last entries for diversity.
 */
function pickSeedQueries(texts: string[], count: number): string[] {
	if (texts.length === 0) return []
	if (texts.length <= count) return texts

	const indices = [0, Math.floor(texts.length / 2), texts.length - 1]
	const result: string[] = []
	const seen = new Set<number>()

	for (const idx of indices) {
		if (!seen.has(idx) && result.length < count) {
			seen.add(idx)
			result.push(texts[idx])
		}
	}
	return result
}
