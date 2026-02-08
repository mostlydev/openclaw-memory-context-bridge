export type ContextBridgeConfig = {
	autoRecall: boolean
	autoCapture: boolean
	recallLimit: number
	captureMax: number
	captureTriggers: RegExp[]
}

const DEFAULT_TRIGGERS = [
	/remember\b/i,
	/prefer|preference/i,
	/decided|decision/i,
	/always|never\b/i,
	/important\b/i,
	/my\s+\w+\s+is/i,
	/i (like|prefer|hate|love|want|need)\b/i,
	/\+\d{10,}/, // phone numbers
	/[\w.-]+@[\w.-]+\.\w+/, // emails
]

function assertAllowedKeys(value: Record<string, unknown>, allowed: string[], label: string) {
	const unknown = Object.keys(value).filter((key) => !allowed.includes(key))
	if (unknown.length > 0) {
		throw new Error(`${label} has unknown keys: ${unknown.join(", ")}`)
	}
}

export const contextBridgeConfigSchema = {
	parse(value: unknown): ContextBridgeConfig {
		const cfg = (
			value && typeof value === "object" && !Array.isArray(value) ? value : {}
		) as Record<string, unknown>

		assertAllowedKeys(
			cfg,
			["autoRecall", "autoCapture", "recallLimit", "captureMax", "captureTriggers"],
			"memory-context-bridge config",
		)

		const extraTriggers: RegExp[] = []
		if (Array.isArray(cfg.captureTriggers)) {
			for (const pattern of cfg.captureTriggers) {
				if (typeof pattern === "string") {
					extraTriggers.push(new RegExp(pattern, "i"))
				}
			}
		}

		return {
			autoRecall: cfg.autoRecall !== false,
			autoCapture: cfg.autoCapture !== false,
			recallLimit: typeof cfg.recallLimit === "number" ? cfg.recallLimit : 5,
			captureMax: typeof cfg.captureMax === "number" ? cfg.captureMax : 3,
			captureTriggers: [...DEFAULT_TRIGGERS, ...extraTriggers],
		}
	},
}
