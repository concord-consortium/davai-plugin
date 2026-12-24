import React from "react";
import { act, render, screen, within } from "@testing-library/react";
import { StreamingAnnouncer } from "./streaming-announcer";
import { SpeechServiceContext } from "../contexts/speech-service-context";
import { ChatTranscriptModel } from "../models/chat-transcript-model";

const provider = (t: any, enqueue: jest.Mock, stopSpeech?: jest.Mock) => (
  <SpeechServiceContext.Provider value={{ speechService: { enqueue, stopSpeech: stopSpeech ?? jest.fn(), resumeSpeech: jest.fn() } as any, isSpeaking: false, currentSpeechText: null }}>
    <StreamingAnnouncer transcript={t} />
  </SpeechServiceContext.Provider>
);

it("enqueues each completed sentence as the streaming message grows", () => {
  const t = ChatTranscriptModel.create({ messages: [] });
  const enqueue = jest.fn();
  const id = t.addStreamingMessage("DAVAI", { content: "One." });
  const { rerender } = render(provider(t, enqueue));
  expect(enqueue).toHaveBeenCalledWith("One.");
  act(() => {
    t.appendToMessage(id, " Two.");
  });
  rerender(provider(t, enqueue));
  expect(enqueue).toHaveBeenCalledWith("Two.");
});

it("flushes the final remainder when the message finalizes (even without trailing punctuation)", () => {
  const t = ChatTranscriptModel.create({ messages: [] });
  const enqueue = jest.fn();
  const id = t.addStreamingMessage("DAVAI", { content: "All done" });
  const { rerender } = render(provider(t, enqueue));
  expect(enqueue).not.toHaveBeenCalled(); // no completed sentence yet
  act(() => {
    t.finalizeStreamingMessage(id, "All done now");
  });
  rerender(provider(t, enqueue));
  expect(enqueue).toHaveBeenCalledWith("All done now");
});

it("after a finished stream, a new streamed turn is still announced", () => {
  const t = ChatTranscriptModel.create({ messages: [] });
  const enqueue = jest.fn();

  // Turn A
  const idA = t.addStreamingMessage("DAVAI", { content: "One." });
  const { rerender } = render(provider(t, enqueue));
  expect(enqueue).toHaveBeenCalledWith("One.");

  // Simulate finishStream: finalizeStreamingMessage keeps content, clears isStreaming
  act(() => { t.finalizeStreamingMessage(idA, "One."); });
  rerender(provider(t, enqueue));

  // Turn B — should still be announced
  let idB!: string;
  act(() => { idB = t.addStreamingMessage("DAVAI", { content: "Two." }); });
  rerender(provider(t, enqueue));
  expect(enqueue).toHaveBeenCalledWith("Two.");
  // Silence TS unused-variable warning
  void idB;
});

it("strips markdown from the spoken/announced text", () => {
  const t = ChatTranscriptModel.create({ messages: [] });
  const enqueue = jest.fn();
  t.addStreamingMessage("DAVAI", { content: "This is **bold** text." });
  render(provider(t, enqueue));
  expect(enqueue).toHaveBeenCalledWith("This is bold text.");
  expect(enqueue).not.toHaveBeenCalledWith(expect.stringContaining("*"));
});

it("voices a bullet marker as the word 'bullet' instead of reading the raw symbol", () => {
  const t = ChatTranscriptModel.create({ messages: [] });
  const enqueue = jest.fn();
  t.addStreamingMessage("DAVAI", { content: "* First item\n" });
  render(provider(t, enqueue));
  expect(enqueue).toHaveBeenCalledWith("bullet First item");
  expect(enqueue).not.toHaveBeenCalledWith(expect.stringContaining("*"));
});

it("preserves a numbered list marker", () => {
  const t = ChatTranscriptModel.create({ messages: [] });
  const enqueue = jest.fn();
  t.addStreamingMessage("DAVAI", { content: "1. Numbered item\n" });
  render(provider(t, enqueue));
  expect(enqueue).toHaveBeenCalledWith("1. Numbered item");
});

it("removing the tracked message stops queued speech", () => {
  const t = ChatTranscriptModel.create({ messages: [] });
  const enqueue = jest.fn();
  const stopSpeech = jest.fn();

  const idA = t.addStreamingMessage("DAVAI", { content: "Hello." });
  const { rerender } = render(provider(t, enqueue, stopSpeech));
  expect(enqueue).toHaveBeenCalledWith("Hello.");

  act(() => { t.removeMessage(idA); });
  rerender(provider(t, enqueue, stopSpeech));
  expect(stopSpeech).toHaveBeenCalled();
});

describe("live region is append-only while a response streams", () => {
  // NVDA re-reads the whole region when a node is removed in the same update that adds
  // one, so a response must never lose nodes while it is still being announced.
  const streamSentences = (count: number) => {
    const t = ChatTranscriptModel.create({ messages: [] });
    const id = t.addStreamingMessage("DAVAI", { content: "" });
    const view = render(provider(t, jest.fn()));
    const region = screen.getByRole("log");
    // Records are read with takeRecords(), so the callback is never needed.
    const observer = new MutationObserver(() => undefined);
    observer.observe(region, { childList: true });
    const removedTexts = () => observer.takeRecords()
      .flatMap((record) => Array.from(record.removedNodes))
      .map((node) => node.textContent);
    for (let i = 1; i <= count; i++) {
      act(() => { t.appendToMessage(id, `Sentence ${i}. `); });
    }
    return { t, id, region, removedTexts, ...view };
  };
  const texts = (region: HTMLElement) => within(region).queryAllByText(/.+/).map((el) => el.textContent);

  it("keeps every sentence of a long response, removing none", () => {
    const { region, removedTexts } = streamSentences(25);
    expect(texts(region)).toEqual(Array.from({ length: 25 }, (_, i) => `Sentence ${i + 1}.`));
    expect(removedTexts()).toEqual([]);
  });

  it("removes nothing when the response finishes", () => {
    const { t, id, region, removedTexts } = streamSentences(3);
    act(() => { t.finalizeStreamingMessage(id, "Sentence 1. Sentence 2. Sentence 3. The end"); });
    expect(texts(region)).toEqual(["Sentence 1.", "Sentence 2.", "Sentence 3.", "The end"]);
    expect(removedTexts()).toEqual([]);
  });

  it("clears a finished response's sentences when the transcript is cleared", () => {
    const { t, id, region } = streamSentences(3);
    act(() => { t.finalizeStreamingMessage(id, "Sentence 1. Sentence 2. Sentence 3. "); });
    expect(texts(region)).toHaveLength(3);
    act(() => { t.clearTranscript(); });
    expect(texts(region)).toEqual([]);
  });

  it("starts the next response with only its own sentences", () => {
    const { t, id, region } = streamSentences(3);
    act(() => { t.finalizeStreamingMessage(id, "Sentence 1. Sentence 2. Sentence 3. "); });
    act(() => { t.addStreamingMessage("DAVAI", { content: "Next one. " }); });
    expect(texts(region)).toEqual(["Next one."]);
  });
});
