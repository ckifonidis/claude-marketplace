// FILE: src/agent-step/tool-choice.ts
//
// The default tool-calling mode and its one resolver. Import-light on purpose:
// compile/protocol.ts reads it and must not pull in the runtime.

/** The tool-calling mode a config that sets no `tool.toolChoice` runs in.
 *  REQUIRED since 5.0.0: every caller turn reaches the engine, so every bound
 *  the engine owns can see it. A host that keeps the auto-mode graph (the
 *  model may answer in plain text with no call) says so with
 *  `toolChoice: "auto"`. */
export const DEFAULT_TOOL_CHOICE = "required" as const;

/** The one resolver of a config's tool-calling mode — activation, the protocol
 *  fragment and the bind options all read it, so they cannot disagree. */
export const toolChoiceOf = (tool: { toolChoice?: "auto" | "required" }): "auto" | "required" =>
  tool.toolChoice ?? DEFAULT_TOOL_CHOICE;
