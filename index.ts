import type { OpenClawPluginApi } from "openclaw/plugin-sdk"
import { buildCaptureHandler } from "./capture.ts"
import type { ContextBridgeConfig } from "./config.ts"
import { contextBridgeConfigSchema } from "./config.ts"
import { buildRecallHandler, markNeedsSeeding } from "./recall.ts"

// Top-level: confirm module is loaded by the gateway
console.log("[memory-context-bridge] module loaded")

export default {
	id: "memory-context-bridge",
	name: "Memory Context Bridge",
	description:
		"Auto-inject QMD memories into sessions and capture facts to memory files. Works with memory-core — no separate vector DB required.",
	kind: "extension" as const,

	register(api: OpenClawPluginApi) {
		console.log("[memory-context-bridge] register() called")
		api.logger.info?.("memory-context-bridge: register() invoked")

		let cfg: ContextBridgeConfig
		try {
			cfg = contextBridgeConfigSchema.parse(api.pluginConfig)
			api.logger.info?.(
				`memory-context-bridge: config parsed: autoRecall=${cfg.autoRecall} autoCapture=${cfg.autoCapture} recallLimit=${cfg.recallLimit}`,
			)
		} catch (err) {
			console.error("[memory-context-bridge] config parse error:", err)
			api.logger.error?.(`memory-context-bridge: config error: ${String(err)}`)
			return
		}

		if (cfg.autoRecall) {
			const recallHandler = buildRecallHandler(api, cfg)

			// On every agent invocation: search QMD and inject relevant context
			api.on(
				"before_agent_start",
				(event: Record<string, unknown>, ctx: Record<string, unknown>) => {
					api.logger.info?.(
						`memory-context-bridge: before_agent_start hook fired (prompt length: ${String(event.prompt ?? "").length})`,
					)
					return recallHandler(
						event as { prompt: string; messages?: unknown[] },
						ctx as {
							agentId?: string
							sessionKey?: string
							workspaceDir?: string
							messageProvider?: string
						},
					)
				},
			)

			// On session start: mark as needing seed (broader recall from recent history)
			api.on("session_start", (_event: Record<string, unknown>, ctx: Record<string, unknown>) => {
				const sessionKey = (ctx.sessionKey ?? ctx.sessionId) as string | undefined
				if (sessionKey) {
					markNeedsSeeding(sessionKey)
					api.logger.info?.("memory-context-bridge: session started, will seed on next message")
				}
			})

			// After compaction: re-seed since context was summarized
			api.on(
				"after_compaction",
				(_event: Record<string, unknown>, ctx: Record<string, unknown>) => {
					const sessionKey = (ctx.sessionKey ?? ctx.sessionId) as string | undefined
					if (sessionKey) {
						markNeedsSeeding(sessionKey)
						api.logger.info?.(
							"memory-context-bridge: compaction detected, will re-seed on next message",
						)
					}
				},
			)

			api.logger.info?.("memory-context-bridge: recall hooks registered")
		}

		if (cfg.autoCapture) {
			const captureHandler = buildCaptureHandler(api, cfg)

			api.on("agent_end", (event: Record<string, unknown>, ctx: Record<string, unknown>) =>
				captureHandler(
					event as { messages: unknown[]; success: boolean; error?: string; durationMs?: number },
					ctx as {
						agentId?: string
						sessionKey?: string
						workspaceDir?: string
						messageProvider?: string
					},
				),
			)

			api.logger.info?.("memory-context-bridge: capture hooks registered")
		}

		api.registerService({
			id: "memory-context-bridge",
			start: () => {
				const features = [cfg.autoRecall ? "recall" : null, cfg.autoCapture ? "capture" : null]
					.filter(Boolean)
					.join("+")
				api.logger.info(`memory-context-bridge: service started (${features})`)
				console.log(`[memory-context-bridge] service started (${features})`)
			},
			stop: () => {
				api.logger.info("memory-context-bridge: stopped")
			},
		})

		api.logger.info?.("memory-context-bridge: register() complete")
		console.log("[memory-context-bridge] register() complete")
	},
}
