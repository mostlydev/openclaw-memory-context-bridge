# openclaw-memory-context-bridge

OpenClaw plugin that bridges memory across session boundaries using the existing QMD/memory-core search system. No separate vector database or API keys required.

## The Problem

OpenClaw's `memory-core` plugin provides great search tools (`memory_search`, `memory_get`) backed by QMD's hybrid vector + BM25 search. But these are **pull-only** — the agent must decide to search its memory. When a session resets or compacts, relevant context is lost unless the agent proactively searches for it.

The `memory-lancedb` plugin solves this with auto-inject hooks, but it runs a separate LanceDB vector store alongside QMD, requiring its own OpenAI API key for embeddings.

## The Solution

This plugin adds lifecycle hooks to the existing QMD memory system:

- **Auto-recall** (`before_agent_start`): On every message, searches QMD with the user's prompt and injects relevant memories as prepended context. Deduplicates within a session so the same chunks aren't injected repeatedly.

- **Seed mode** (`session_start` / `after_compaction`): After a session reset or compaction, the first message triggers a broader search using recent conversation history to re-establish context.

- **Auto-capture** (`agent_end`): After each conversation, scans messages for important facts (preferences, decisions, contact info) and appends them to `memory/YYYY-MM-DD.md`. QMD auto-indexes the file on its next sync cycle.

## Install

```bash
openclaw plugins install openclaw-memory-context-bridge
```

Or clone and symlink:

```bash
git clone https://github.com/mostlydev/openclaw-memory-context-bridge ~/.openclaw/extensions/openclaw-memory-context-bridge
```

## Configure

Add to `openclaw.json`:

```json
{
  "plugins": {
    "entries": {
      "memory-context-bridge": {
        "enabled": true
      }
    }
  }
}
```

### Options

| Key | Type | Default | Description |
|-----|------|---------|-------------|
| `autoRecall` | boolean | `true` | Inject relevant memories on every message |
| `autoCapture` | boolean | `true` | Capture facts to memory files after conversations |
| `recallLimit` | number | `5` | Max memory chunks per search |
| `captureMax` | number | `3` | Max facts captured per conversation |
| `captureTriggers` | string[] | `[]` | Extra regex patterns for capture (case-insensitive) |

### Requirements

- `memory-core` plugin must be enabled (provides QMD search)
- QMD memory backend should be configured (`memory.backend: "qmd"`)

## How It Works

### Recall Flow

```
User sends message
  → before_agent_start fires
  → Plugin calls memory_search tool with the prompt
  → Results deduped against already-injected chunks
  → New chunks prepended as <memory-context> block
  → Agent sees relevant context without having to search
```

### Seed Flow (after session reset/compaction)

```
Session resets or compacts
  → session_start / after_compaction fires
  → Plugin marks session for seeding
  → Next message triggers seed mode:
    → Takes recent conversation messages
    → Searches QMD with diverse queries from history
    → Injects broader context to re-establish awareness
```

### Capture Flow

```
Conversation ends
  → agent_end fires
  → Plugin scans user+assistant messages
  → Filters through trigger patterns (preferences, decisions, etc.)
  → Appends matches to memory/YYYY-MM-DD.md
  → QMD indexes the file on next sync (~1.5s)
```

## License

MIT
