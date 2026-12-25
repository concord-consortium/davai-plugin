import { BaseMessage, trimMessages } from "@langchain/core/messages";
import { MAX_TOKENS } from "../constants.js";

// An image costs the model a roughly fixed number of tokens however long its base64 data is.
const kImageTokens = 1500;
const isImageBlock = (block: any) => block?.type === "image_url" || block?.type === "image";

const contentLength = (content: any): number => {
  if (typeof content === "string") return content.length;
  if (Array.isArray(content)) {
    return content.reduce((sum, block) => sum + (isImageBlock(block) ? kImageTokens * 4 : contentLength(block)), 0);
  }
  return JSON.stringify(content ?? "").length;
};

// Simple token estimation: roughly 4 characters per token.
export const tokenCounter = (messages: any[]) => {
  const totalLength = messages.reduce((sum, message) => sum + contentLength(message.content || ""), 0);
  return Math.ceil(totalLength / 4);
};

export const escapeCurlyBraces = (text: string) => {
  return text.replace(/\{/g, "{{").replace(/\}/g, "}}");
};

// Drops the oldest turns once the conversation is too long. The result always starts on a
// user message: a tool result whose request was dropped is rejected by the provider, and
// since the conversation is kept, every later turn would fail the same way.
export const trimHistory = (messages: BaseMessage[]) => trimMessages({
  maxTokens: MAX_TOKENS,
  strategy: "last",
  tokenCounter,
  includeSystem: true,
  allowPartial: false,
  startOn: "human",
}).invoke(messages);
