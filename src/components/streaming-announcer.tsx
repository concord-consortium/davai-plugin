import React, { useEffect, useRef, useState } from "react";
import { observer } from "mobx-react-lite";
import { ChatTranscript } from "../types";
import { useSpeechService } from "../contexts/speech-service-context";
import { extractCompletedChunks } from "../utils/stream-utils";
import { chunkToSpeech, TableSpeechState } from "../utils/speech-text";

interface IProps { transcript: ChatTranscript; }

// Observes the single streaming DAVAI message and drives streamed a11y output:
// each newly-completed sentence/bullet is spoken (queued, never interrupting) and
// appended as a separate node in a polite live region (screen readers queue these).
//
// The region is append-only for the life of a response. NVDA re-reads the WHOLE region
// when an update removes a node as well as adding one, so nodes are only cleared when
// the next response starts.
export const StreamingAnnouncer = observer(({ transcript }: IProps) => {
  const speechService = useSpeechService();
  const [nodes, setNodes] = useState<{ key: string; text: string }[]>([]);
  const consumedRef = useRef(0);
  const idRef = useRef<string | undefined>(undefined);
  const tableStateRef = useRef<TableSpeechState>({ header: null });

  // Track the streaming message BY ID so we still see it after it finalizes
  // (isStreaming flips to false) and can flush its final sentence.
  const streaming = transcript.messages.find((m) => m.isStreaming);
  if (streaming && streaming.id !== idRef.current) {
    idRef.current = streaming.id;       // adjust refs during render (allowed for prop-derived state)
    consumedRef.current = 0;
    tableStateRef.current = { header: null };
  }
  const tracked = idRef.current ? transcript.messages.find((m) => m.id === idRef.current) : undefined;
  const trackedContent = tracked?.messageContent.content ?? "";
  const trackedDone = tracked ? !tracked.isStreaming : false;

  // New streaming message → clear the previous response's nodes and clear any Escape
  // suppression from it (so the new response is read). Not run when a response merely
  // finishes: its nodes stay until the next one starts.
  useEffect(() => {
    if (!streaming?.id) return;
    setNodes([]);
    speechService.resumeSpeech();
  }, [streaming?.id, speechService]);

  // If the tracked streaming message was removed (discarded on a mixed text+tool
  // turn), stop any queued speech for it and reset.
  useEffect(() => {
    if (idRef.current && !tracked) {
      speechService.stopSpeech();
      idRef.current = undefined;
      setNodes([]);
    }
  }, [tracked, speechService]);

  // Emit newly-completed chunks; on finalize, force-flush the remaining tail.
  useEffect(() => {
    if (!idRef.current || !tracked) return;
    const pending = trackedContent.slice(consumedRef.current);
    const { chunks, remainder } = extractCompletedChunks(pending);
    const rawToEmit = [...chunks, ...(trackedDone && remainder.trim() ? [remainder.trim()] : [])];
    if (rawToEmit.length > 0) {
      // Advance consumption by the RAW extraction (independent of markdown stripping),
      // so a markdown-only chunk can't stall progress.
      consumedRef.current = trackedDone ? trackedContent.length : trackedContent.length - remainder.length;
      // Strip markdown + linearize table rows for the spoken/announced text; drop
      // chunks that are empty once processed (e.g. table header/separator rows).
      const spoken = rawToEmit.map((c) => chunkToSpeech(c, tableStateRef.current)).filter((t) => t.trim());
      if (spoken.length > 0) {
        for (const text of spoken) speechService.enqueue(text);
        const added = spoken.map((text, i) => ({ key: `${idRef.current}-${consumedRef.current}-${i}`, text }));
        setNodes((prev) => [...prev, ...added]);
      }
    }
    if (trackedDone) idRef.current = undefined; // stop tracking once finalized + flushed
  }, [tracked, trackedContent, trackedDone, speechService]);

  // role="log" makes additions announced in order (better cross-AT, esp. VoiceOver,
  // which clobbers plain aria-live="polite" regions on rapid updates).
  return (
    <div className="visually-hidden" role="log" aria-live="polite" aria-atomic="false">
      {nodes.map((n) => <div key={n.key}>{n.text}</div>)}
    </div>
  );
});
