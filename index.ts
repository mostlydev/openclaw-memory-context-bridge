import type { OpenClawPluginApi } from "openclaw/plugin-sdk"
import { buildCaptureHandler } from "./capture.ts"
import { contextBridgeConfigSchema } from "./config.ts"
import { buildRecallHandler, markNeedsSeeding } from "./recall.ts"

export default {
	id: "memory-context-bridge",
	name: "Memory Context Bridge",
	description:
		"Auto-inject QMD memories into sessions and capture facts to memory files. Works with memory-core — no separate vector DB required.",
	kind: "memory" as const,
	configSchema: contextBridgeConfigSchema,

	register(api: OpenClawPluginApi) {
		const cfg = contextBridgeConfigSchema.parse(api.pluginConfig)

		if (cfg.autoRecall) {
			const recallHandler = buildRecallHandler(api, cfg)

			// On every agent invocation: search QMD and inject relevant context
			api.on("before_agent_start", (event: Record<string, unknown>, ctx: Record<string, unknown>) =>
				recallHandler(
					event as { prompt: string; messages?: unknown[] },
					ctx as {
						agentId?: string
						sessionKey?: string
						workspaceDir?: string
						messageProvider?: string
					},
				),
			)

			// On session start: mark as needing seed (broader recall from recent history)
			api.on("session_start", (_event: Record<string, unknown>, ctx: Record<string, unknown>) => {
				const sessionKey = ctx.sessionKey as string | undefined
				if (sessionKey) {
					markNeedsSeeding(sessionKey)
					api.logger.info?.(`memory-context-bridge: session started, will seed on next message`)
				}
			})

			// After compaction: re-seed since context was summarized
			api.on(
				"after_compaction",
				(_event: Record<string, unknown>, ctx: Record<string, unknown>) => {
					const sessionKey = ctx.sessionKey as string | undefined
					if (sessionKey) {
						markNeedsSeeding(sessionKey)
						api.logger.info?.(
							`memory-context-bridge: compaction detected, will re-seed on next message`,
						)
					}
				},
			)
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
		}

		api.registerService({
			id: "memory-context-bridge",
			start: () => {
				const features = [cfg.autoRecall ? "recall" : null, cfg.autoCapture ? "capture" : null]
					.filter(Boolean)
					.join("+")
				api.logger.info(`memory-context-bridge: active (${features})`)
			},
			stop: () => {
				api.logger.info("memory-context-bridge: stopped")
			},
		})
	},
}
