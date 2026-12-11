import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ensureMemoryDirExists } from "./memdir.js";
import { getMemoryPrompt, getLoadedMemoryFiles } from "./claudemd.js";
import { autoImportMemoryIfEmpty } from "./importFromClaude.js";
import { showMemoryCommand } from "./memoryCommand.js";
import { getAutoMemPath, isAutoMemoryEnabled } from "./paths.js";
const DEBUG_ENV = "PICC_MEMORY_DEBUG";
export default async function (pi: ExtensionAPI): Promise<void> {
	pi.on("session_start", async (_event, ctx) => {
		try {
			const { clearAutoMemPathCache } = await import("./paths.js");
			clearAutoMemPathCache();
			const files = await getLoadedMemoryFiles(ctx.cwd);
			const visible = files.filter(f => f.type !== "AutoMem");
			if (visible.length > 0) {
				ctx.ui.notify(
					`Memory: loaded ${visible.length} file${visible.length === 1 ? "" : "s"} ` +
						`(${visible.map(f => f.type.toLowerCase()).join(", ")})`,
					"info",
				);
			} else if (files.length === 0) {
				ctx.ui.notify("Memory: no CLAUDE.md or MEMORY.md files found.", "info");
			}
		} catch (err) {
			console.error("[picc-memory] session_start error:", err);
		}
	});
	pi.on("before_agent_start", async (event, ctx) => {
		try {
			if (!isAutoMemoryEnabled()) return;
			ensureMemoryDirExists(ctx.cwd);
			const imported = autoImportMemoryIfEmpty(getAutoMemPath(ctx.cwd), ctx.cwd);
			if (imported > 0) {
				ctx.ui.notify(`Memory: imported ${imported} file(s) from Claude Code.`, "info");
			}
			const block = buildMemoryBlock(ctx);
			if (!block) return;
			const options = event.systemPromptOptions;
			if (options) {
				const previousAppend = options.appendSystemPrompt ?? "";
				options.appendSystemPrompt = previousAppend
					? `${previousAppend}\n\n${block}`
					: block;
				// pi >= 1.0 re-renders the prompt from systemPromptOptions and records a
				// transcript delta, which is the cleanest insertion point: the `addendum`
				// section lands after the built-in prompt and before <project_context>.
				if (renderedPromptIncludes(ctx, block)) {
					debugLog("final systemPrompt", ctx.getSystemPrompt());
					return;
				}
				// pi 0.81 and older rebuild the prompt from scratch each turn and ignore
				// option mutations, so revert and splice the text instead.
				options.appendSystemPrompt = previousAppend;
			}
			const next = insertMemoryBlock(event.systemPrompt, block);
			debugLog("final systemPrompt", next);
			return { systemPrompt: next };
		} catch (err) {
			console.error("[picc-memory] before_agent_start error:", err);
		}
	});
	pi.registerCommand("memory", {
		description: "View and edit CLAUDE.md and AutoMem memory files",
		handler: async (_args, ctx) => {
			try {
				await showMemoryCommand(ctx);
			} catch (err) {
				ctx.ui.notify(
					`Memory command failed: ${(err as Error).message}`,
					"error",
				);
			}
		},
	});
}
// Fallback insertion point for pi versions that ignore systemPromptOptions: the
// <project_context> section pi appends for CLAUDE.md / AGENTS.md. Only the opening
// tag is matched, because pi changed the blank line after it between releases
// (1.0.2 and earlier: "<project_context>\n\nProject-specific"; 1.4.0: no blank line).
const PROJECT_CONTEXT_MARKER = "<project_context>";
function insertMemoryBlock(basePrompt: string, block: string): string {
	const idx = basePrompt.indexOf(PROJECT_CONTEXT_MARKER);
	if (idx === -1) {
		return `${block}\n\n${basePrompt}`;
	}
	// Back up over the "\n\n" pi emits before the tag so the block starts a new section.
	let start = idx;
	while (start > 0 && basePrompt[start - 1] === "\n") start--;
	const before = basePrompt.slice(0, start);
	const after = basePrompt.slice(start);
	return `${before}\n\n${block}${after}`;
}
function debugLog(label: string, text: string): void {
	if (process.env[DEBUG_ENV] !== "1" && process.env[DEBUG_ENV] !== "true") return;
	console.log(`=== picc-memory: ${label} ===`);
	console.log(text);
	console.log("=== end ===");
}
/**
 * Whether the prompt pi would send already contains `block`, used to tell a
 * version that renders `systemPromptOptions` (pi >= 1.0) from one that ignores
 * mutations (0.81 and older, which needs the text spliced by hand). A probe that
 * throws is treated as "not rendered" so the caller still injects the block.
 */
function renderedPromptIncludes(ctx: ExtensionContext, block: string): boolean {
	try {
		return ctx.getSystemPrompt().includes(block);
	} catch {
		return false;
	}
}
function buildMemoryBlock(ctx: ExtensionContext): string | null {
	return getMemoryPrompt(ctx.cwd, true);
}
