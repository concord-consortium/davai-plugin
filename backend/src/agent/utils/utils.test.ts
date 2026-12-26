import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { tokenCounter, escapeCurlyBraces, trimHistory } from "./utils.js";

describe("tokenCounter", () => {
  it("should count tokens correctly for a single message", () => {
    const messageLength = 32;
    // Simple token estimation - roughly 4 characters per token
    const maxTokens = 4;
    const messages = [
      { content: `This sentence is ${messageLength} tokens long.` }
    ];
    const count = tokenCounter(messages);
    expect(count).toBe(messageLength / maxTokens);
  });
});

describe("escapeCurlyBraces", () => {
  it("should escape curly braces in text", () => {
    const input = "This is a test with {curly braces} and {{double braces}}.";
    const expected = "This is a test with {{curly braces}} and {{{{double braces}}}}.";
    expect(escapeCurlyBraces(input)).toBe(expected);
  });
});

describe("conversation trimming", () => {
  const image = (kb: number) => ({ type: "image_url", image_url: { url: `data:image/png;base64,${"A".repeat(kb * 1000)}` } });
  const toolCall = (id: string) => new AIMessage({ content: "", tool_calls: [{ id, name: "create_request", args: {} }] });
  const graphResult = (id: string) => new ToolMessage({
    tool_call_id: id,
    content: [{ type: "text", text: "This is the image of the graph." }, image(100)] as any,
  });

  it("counts a graph image by what it costs the model, not by the length of its data", () => {
    // A 100 KB image is about 1,500 tokens to the model. Counting its characters made it 25,000.
    expect(tokenCounter([graphResult("a")])).toBeLessThan(2000);
  });

  it("keeps a conversation with several graph images whole", async () => {
    const messages = [];
    for (let i = 0; i < 6; i++) {
      messages.push(new HumanMessage(`describe graph ${i}`), toolCall(`t${i}`), graphResult(`t${i}`), new AIMessage("ok"));
    }
    expect(await trimHistory(messages)).toHaveLength(messages.length);
  });

  it("never starts the trimmed conversation on a tool result", async () => {
    // A tool result whose request was trimmed away is rejected by the provider, and the
    // thread then fails on every later turn.
    const big = "x".repeat(120000);
    const messages = [];
    for (let i = 0; i < 8; i++) {
      messages.push(new HumanMessage(`question ${i}`), toolCall(`t${i}`),
        new ToolMessage({ tool_call_id: `t${i}`, content: big }), new AIMessage("answer"));
    }
    for (let extra = 0; extra < 4; extra++) {
      const trimmed = await trimHistory(messages.slice(0, messages.length - extra));
      expect(trimmed.length).toBeLessThan(messages.length - extra);
      expect(trimmed.length).toBeGreaterThan(0);
      expect(trimmed[0]).toBeInstanceOf(HumanMessage);
    }
  });
});
