import { cancelAllCues, cancelCue, playCue } from "../utils/cue-audio-player";
import { kStartCueTime, TransportManager } from "./transport-manager";

jest.mock("../utils/cue-audio-player", () => ({
  playCue: jest.fn(),
  cancelAllCues: jest.fn(),
  cancelCue: jest.fn(),
}));

const mockTransport: any = {
  state: "stopped",
  seconds: 0,
  loop: false,
  loopEnd: 0,
  handlers: {} as Record<string, (time: number) => void>,
  on: jest.fn((event: string, handler: (time: number) => void) => { mockTransport.handlers[event] = handler; }),
  off: jest.fn(),
  start: jest.fn(),
  pause: jest.fn(),
  stop: jest.fn(),
  cancel: jest.fn(),
  clear: jest.fn(),
  schedule: jest.fn((_callback: (time: number) => void, _time: number) => 1),
  scheduleRepeat: jest.fn(() => 2),
  // The position that is audible now. Tone's `seconds` runs 0.1 s ahead of it.
  audibleSeconds: undefined as number | undefined,
  getSecondsAtTime: jest.fn((): number => mockTransport.audibleSeconds ?? mockTransport.seconds),
};

const mockOutputGain = { rampTo: jest.fn(), value: 1 };

jest.mock("tone", () => ({
  getTransport: () => mockTransport,
  getContext: () => ({ lookAhead: 0 }),
  immediate: () => 0,
  now: () => 0,
  Panner: jest.fn(() => ({ connect: jest.fn(() => ({ pan: {} })), dispose: jest.fn() })),
  Gain: jest.fn(() => ({ toDestination: jest.fn(() => ({ gain: mockOutputGain, dispose: jest.fn() })) })),
}));

const cuesPlayed = () => (playCue as jest.Mock).mock.calls.map(call => call[0]);

// Puts the fake transport in a state and tells the manager about it, as Tone would.
const transportBecomes = (state: "started" | "paused" | "stopped", seconds: number) => {
  mockTransport.state = state;
  mockTransport.seconds = seconds;
  const event = { started: "start", paused: "pause", stopped: "stop" }[state];
  mockTransport.handlers[event](0);
};

describe("TransportManager cues", () => {
  let manager: TransportManager;

  beforeEach(() => {
    jest.clearAllMocks();
    mockTransport.state = "stopped";
    mockTransport.seconds = 0;
    mockTransport.loop = false;
    mockTransport.audibleSeconds = undefined;
    jest.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
    manager = new TransportManager();
  });

  it("says start when playback begins from the beginning", () => {
    manager.playPause();

    expect(cuesPlayed()).toEqual(["start"]);
    expect(mockTransport.start).toHaveBeenCalledTimes(1);
  });

  it("does not say start when resuming partway through", () => {
    manager.playPause();
    transportBecomes("started", 0);
    transportBecomes("paused", 2);
    (playCue as jest.Mock).mockClear();

    manager.playPause();

    expect(mockTransport.start).toHaveBeenCalledTimes(2);
    expect(cuesPlayed()).toEqual([]);
  });

  it("says end when playback reaches the end without looping", () => {
    manager.playPause();
    transportBecomes("started", 0);
    (playCue as jest.Mock).mockClear();

    transportBecomes("paused", manager.duration);

    expect(cuesPlayed()).toEqual(["end"]);
  });

  it("says start again after playing to the end and pressing play", () => {
    manager.playPause();
    transportBecomes("started", 0);
    transportBecomes("paused", manager.duration);
    (playCue as jest.Mock).mockClear();

    manager.playPause();

    expect(cuesPlayed()).toEqual(["start"]);
  });

  it("waits for the start cue to finish before the points begin", () => {
    manager.playPause();

    const [startTime, offset] = mockTransport.start.mock.calls[0];
    // Tone measures a relative time from 0.1 s ahead, so this is kStartCueTime from now.
    expect(parseFloat(startTime)).toBeCloseTo(kStartCueTime - 0.1);
    expect(kStartCueTime).toBeGreaterThan(0.22);
    expect(offset).toBe(0);
  });

  it("ignores a second press while waiting for the start cue", () => {
    manager.playPause();
    manager.playPause();

    expect(cuesPlayed()).toEqual(["start"]);
    expect(mockTransport.start).toHaveBeenCalledTimes(1);
  });

  it("says start, not end, in a gap before each pass of a looping sonification", () => {
    mockTransport.loop = true;
    manager.setLooping(true);
    manager.playPause();
    transportBecomes("started", 0);
    (playCue as jest.Mock).mockClear();

    // The cue is scheduled where the points end, and the loop wraps only after the cue.
    const endOfPoints = manager.duration + 0.15;
    const cueCalls = mockTransport.schedule.mock.calls.filter((call: any[]) => call[1] === endOfPoints);
    expect(cueCalls.length).toBeGreaterThan(0);
    expect(mockTransport.loopEnd).toBeCloseTo(endOfPoints + kStartCueTime);

    const [cueCallback] = cueCalls[cueCalls.length - 1];
    cueCallback(0.1);
    mockTransport.handlers.loop(0);
    cueCallback(0.1);
    mockTransport.handlers.loop(0);

    expect(cuesPlayed()).toEqual(["start", "start"]);
    // The callback runs 0.1 s early, and the cue is told to wait out the difference.
    expect((playCue as jest.Mock).mock.calls[0][1]).toBeCloseTo(0.1);
  });

  it("silences the tones during the gap, and restores them for the next pass", () => {
    // A continuous tone that is still sounding at the end of the points would otherwise
    // carry on through the gap, over the word "start".
    mockTransport.loop = true;
    manager.setLooping(true);
    manager.playPause();
    transportBecomes("started", 0);
    mockOutputGain.rampTo.mockClear();

    const endOfPoints = manager.duration + 0.15;
    const callbacksAt = (when: number) => mockTransport.schedule.mock.calls
      .filter((call: any[]) => call[1] === when).map((call: any[]) => call[0]);

    callbacksAt(endOfPoints).forEach((callback: (time: number) => void) => callback(7));
    expect(mockOutputGain.rampTo).toHaveBeenLastCalledWith(0, expect.any(Number), 7);

    callbacksAt(0).forEach((callback: (time: number) => void) => callback(8));
    expect(mockOutputGain.rampTo).toHaveBeenLastCalledWith(1, expect.any(Number), 8);
  });

  it("restores the tones when playing from the beginning", () => {
    manager.playPause();

    expect(mockOutputGain.rampTo).toHaveBeenLastCalledWith(1, expect.any(Number));
  });

  it("drops a start cue that is queued or speaking when playback is paused", () => {
    mockTransport.loop = true;
    manager.setLooping(true);
    manager.playPause();
    transportBecomes("started", 0);
    (cancelCue as jest.Mock).mockClear();

    transportBecomes("paused", 3);

    expect(cancelCue).toHaveBeenCalledWith("start");
  });

  it("lets the last tone ring out when looping is turned off just before the gap", () => {
    // Tone's position runs 0.1 s ahead of what is audible. Once it passes the end of the
    // points the pause scheduled there can no longer fire, but the listener is not there yet.
    mockTransport.loop = true;
    manager.setLooping(true);
    manager.playPause();
    transportBecomes("started", 0);
    const endOfPoints = manager.duration + 0.15;
    mockTransport.seconds = endOfPoints + 0.04;
    mockTransport.audibleSeconds = endOfPoints - 0.06;
    mockTransport.pause.mockClear();

    mockTransport.loop = false;
    manager.setLooping(false);

    expect(mockTransport.pause).toHaveBeenCalledTimes(1);
    expect(mockTransport.pause.mock.calls[0][0]).toBeCloseTo(0.06);
  });

  it("ends playback when looping is turned off during the gap before the next pass", () => {
    // By then the point where a non-looping sonification pauses has gone by, so a pause
    // scheduled there would never fire and playback would run on in silence.
    mockTransport.loop = true;
    manager.setLooping(true);
    manager.playPause();
    transportBecomes("started", 0);
    mockTransport.seconds = manager.duration + 0.15 + kStartCueTime / 2;
    mockTransport.pause.mockClear();
    (cancelAllCues as jest.Mock).mockClear();

    mockTransport.loop = false;
    manager.setLooping(false);

    expect(mockTransport.pause).toHaveBeenCalledTimes(1);
    // The "start" cue for the pass that will not happen is cut off.
    expect(cancelAllCues).toHaveBeenCalled();
  });

  it("lets playback run to its end when looping is turned off partway through a pass", () => {
    mockTransport.loop = true;
    manager.setLooping(true);
    manager.playPause();
    transportBecomes("started", 0);
    mockTransport.seconds = 2;
    mockTransport.pause.mockClear();

    mockTransport.loop = false;
    manager.setLooping(false);

    expect(mockTransport.pause).not.toHaveBeenCalled();
  });

  it("does not schedule a start cue at the end when not looping", () => {
    manager.playPause();
    transportBecomes("started", 0);
    (playCue as jest.Mock).mockClear();

    for (const [callback] of mockTransport.schedule.mock.calls) callback(0);

    expect(cuesPlayed()).toEqual([]);
  });

  it("does not say end when the speed changes after a finished sonification", () => {
    manager.playPause();
    transportBecomes("started", 0);
    transportBecomes("paused", manager.duration);
    (playCue as jest.Mock).mockClear();

    // Changing the speed while paused restarts the transport at the matching position
    // and pauses it again at once, which is not the sonification reaching its end.
    manager.setSpeed(2);
    transportBecomes("started", manager.duration);
    transportBecomes("paused", manager.duration);

    expect(cuesPlayed()).toEqual([]);
  });

  it("still says end on the next full play after a speed change", () => {
    manager.playPause();
    transportBecomes("started", 0);
    transportBecomes("paused", manager.duration);
    manager.setSpeed(2);
    transportBecomes("started", manager.duration);
    transportBecomes("paused", manager.duration);

    manager.playPause();
    transportBecomes("started", 0);
    (playCue as jest.Mock).mockClear();
    transportBecomes("paused", manager.duration);

    expect(cuesPlayed()).toEqual(["end"]);
  });

  it("does not say start when the speed changes during playback", () => {
    manager.playPause();
    transportBecomes("started", 1);
    (playCue as jest.Mock).mockClear();

    manager.setSpeed(2);

    expect(cuesPlayed()).toEqual([]);
  });
});
