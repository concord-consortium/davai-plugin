// Turn inputs for the AgentCore container. The client posts one of these to
// /invocations (or sends it over /ws), and `threadId` doubles as the AgentCore
// runtimeSessionId. `toolset` names the tools the client can carry out, so that a client
// which names none is only ever offered the original ones.

export interface MessageTurnInput {
  kind?: "message";
  llmId: string;
  threadId: string;
  message: string;
  dataContexts?: any[];
  graphs?: any[];
  effort?: string;
  toolset?: number;
}

export interface ToolTurnInput {
  kind: "tool";
  llmId: string;
  threadId: string;
  message: {
    content: string | any[];
    tool_call_id: string;
  };
  // The state after the tool ran. Only tool set 2 uses them; when they are missing, the
  // model keeps seeing the thread's previous values.
  dataContexts?: any[];
  graphs?: any[];
  effort?: string;
  toolset?: number;
}

export type TurnInput = MessageTurnInput | ToolTurnInput;
