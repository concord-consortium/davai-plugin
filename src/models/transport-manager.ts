import * as Tone  from "tone";
import { action, computed, makeObservable, observable } from "mobx";
import { cancelAllCues, cancelCue, playCue } from "../utils/cue-audio-player";

export interface ITransportEventScheduler {
  scheduleTransportEvents(manager: TransportManager): (() => void) | undefined;
}

const kDefaultDuration = 5;

// Small buffer added after the last scheduled event so the final tone can ring out
// before the transport pauses.
const kEndBuffer = 0.15;

// Number of intervals to divide the duration into for scheduling
export const kStepCount = 1000;

// How far ahead to schedule transport events, in seconds
const kLookAheadTime = 0.1;
// How long to delay the transport start to allow for pre-scheduling events
const kStartDelayTime = `+${kLookAheadTime}`;

// How long to leave for the spoken "start" cue, in seconds. The points wait this long so
// the word and the first tones don't overlap. The word is over by about 0.22 s.
export const kStartCueTime = 0.35;
// A relative Tone time is measured from Tone.now(), which is already kLookAheadTime ahead.
const kStartAfterCueTime = `+${kStartCueTime - kLookAheadTime}`;

// How quickly the tones are faded out and back in around the loop gap, in seconds.
// Short enough to be heard as a cut, long enough not to click.
const kOutputFadeTime = 0.02;

// Note: that Tone.now() and Tone.getTransport().seconds add the lookAhead time
// to the returned time. See tone-js.md for more details.

// Handle tick to second precision issues with approximate comparisons
const tickTimeTolerance = 0.01; // 10 ms tolerance
function approxGreaterOrEqual(a: number, b: number): boolean {
  return a >= b - tickTimeTolerance;
}
function approxLessOrEqual(a: number, b: number): boolean {
  return a <= b + tickTimeTolerance;
}

// In Jest tests, Tone.Context is undefined
if (Tone.Context) {
  // We aren't using Tone.js for interactive sounds. It is OK if there is a slight
  // delay before the sonification of the graph starts. So we tell the AudioContext
  // this so it can improve the sound quality.
  // This is called globally so the context is setup before any Tone methods are called.
  Tone.setContext(new Tone.Context({ latencyHint : "playback" }));
}

export class TransportManager {
  // Everything the schedulers play passes through here, so it can be silenced as a whole.
  output = new Tone.Gain(1).toDestination();
  pan = new Tone.Panner(-1).connect(this.output);
  input: Tone.InputNode = this.pan;

  speed = 1;
  durationScale = 1;
  state = Tone.getTransport().state;
  position = Tone.getTransport().seconds;
  looping = Tone.getTransport().loop;

  animationFrameId: number | null = null;
  panScheduleId: number | null = null;
  endPauseScheduleId: number | null = null;
  loopGapScheduleIds: number[] = [];
  // True from pressing play at the beginning until the transport reports it has started.
  startPending = false;
  // True while a paused transport is being moved to a new position, which pauses it again.
  repositioning = false;

  scheduledEventDisposers: (() => void)[] = [];
  transportEventScheduler: ITransportEventScheduler | null = null;

  constructor() {
    makeObservable(this, {
      speed: observable,
      durationScale: observable,
      state: observable,
      updateState: action,
      position: observable,
      setPosition: action,
      setSpeed: action,
      setDurationScale: action,
      duration: computed,
      isPlaying: computed,
      isPaused: computed,
      isStopped: computed,
      looping: observable,
      setLooping: action,
    });

    // We update the position observable with an animation frame loop
    // This animation frame loop is started and stopped based on transport events
    this.stepAnimationFrame = this.stepAnimationFrame.bind(this);

    const transport = Tone.getTransport();

    // Increase the lookAhead time to help with scheduling accuracy
    Tone.getContext().lookAhead = kLookAheadTime;

    // Based on experimentation, we've verified that the transport state
    // and position properties return the updated values when used in
    // the event listeners.
    this.handleStart = this.handleStart.bind(this);
    this.handleStop = this.handleStop.bind(this);
    this.handlePause = this.handlePause.bind(this);
    this.handleLoop = this.handleLoop.bind(this);
    transport.on("start", this.handleStart);
    transport.on("stop", this.handleStop);
    transport.on("pause", this.handlePause);
    transport.on("loop", this.handleLoop);

    // Set the transport loop end to match the duration, in case looping is enabled
    this.updateLoopEnd();
  }

  setTransportEventScheduler(scheduler: ITransportEventScheduler) {
    this.transportEventScheduler = scheduler;
  }

  stepAnimationFrame() {
    if (this.state !== "started") {
      // If we are not playing then the position should not be updated anymore and
      // we should not schedule another animation frame.
      return;
    }
    // We use the immediate time to get the current transport time without the lookAhead.
    // See tone-js.md for more details.
    const rawPosition = Tone.getTransport().getSecondsAtTime(Tone.immediate());
    // Guard against stale position reads from a previous play-through. When the
    // transport restarts with a delayed start (kStartDelayTime), Tone.immediate() can
    // briefly return a time before the new start, causing getSecondsAtTime to return
    // the old paused position. During active playback, position should stay within
    // [0, duration]. The transport pauses at the end, stopping this animation loop.
    if (rawPosition >= 0 && rawPosition <= this.duration) {
      this.setPosition(rawPosition);
    }
    this.animationFrameId = requestAnimationFrame(this.stepAnimationFrame);
  }

  stopAnimationFrame() {
    if (this.animationFrameId != null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }

  handleStart(eventTime: number) {
    this.startPending = false;
    this.updateState(eventTime);
    this.animationFrameId = requestAnimationFrame(this.stepAnimationFrame);
  }

  handleStop(eventTime: number) {
    this.updateState(eventTime);
    // It seems like sometimes the position isn't exactly 0 when stopped
    if (this.position !== 0) {
      // eslint-disable-next-line no-console
      console.log("TransportManager: transport stopped but position is not zero", {
        managerSeconds: this.position,
        transportSeconds: Tone.getTransport().seconds,
        transportPosition: Tone.getTransport().position,
        transportTicks: Tone.getTransport().ticks,
      });
    }
    this.stopAnimationFrame();
  }

  handleLoop() {
    // Nothing to do: the "start" cue for the next pass is scheduled just before the
    // loop wraps. See updateEndPause.
  }

  // Note: There is a bug in Tone.js where the underlying oscillator node can become
  // orphaned from the ToneOscillator. This results in the sound still playing after
  // the transport is paused or stopped. https://github.com/Tonejs/Tone.js/issues/1382
  // There might also be bug in this manager which causes this problem as well.
  // At least in one case hitting the reset button stopped the oscillator from playing.
  handlePause(eventTime: number) {
    this.updateState(eventTime);
    this.stopAnimationFrame();
    // A "start" cue for the next pass of a loop may be queued or speaking. That pass is
    // not going to happen now.
    cancelCue("start");
    // Play the "end" cue when playback reaches the end of the sonification.
    // We detect this here rather than via a transport.schedule() callback because
    // transport.schedule() can fire multiple times near the end boundary, queuing
    // duplicate cues. The pause listener fires exactly once.
    // A pause that only repositions a paused transport is not the sonification ending.
    if (this.isEnded && !this.repositioning) {
      playCue("end");
    }
    this.repositioning = false;
  }

  updateState(eventTime: number) {
    this.state = Tone.getTransport().state;
    // When the state changes, we set the position based on the event time
    // The event time will be roughly `lookAhead` seconds ahead of the
    // immediate time. Since we won't be updating the position after pause
    // and stop events we need to get the position that the transport will
    // actually be at when the sounds stop.
    // In an earlier version of this code we saw cases where the position
    // will not exactly be zero when the transport is stopped. To handle that,
    // when figuring out if the transport is at the beginning we check if the position
    // with a tolerance.
    this.position = Tone.getTransport().getSecondsAtTime(eventTime);
  }

  setPosition(newPosition: number) {
    this.position = newPosition;
  }

  get duration () {
    return (kDefaultDuration / this.speed) * this.durationScale;
  }

  setDurationScale(scale: number) {
    this.durationScale = Math.max(scale, 0.05);
    this.updateLoopEnd();
  }

  get isPlaying() {
    return this.state === "started";
  }

  get isPaused() {
    return this.state === "paused";
  }

  get isStopped() {
    return this.state === "stopped";
  }

  get isEnded() {
    return this.isPaused && approxGreaterOrEqual(this.position, this.duration);
  }

  get isAtBeginning() {
    return (this.isPaused || this.isStopped) && approxLessOrEqual(this.position, 0);
  }

  updateSyncedPan() {
    // The latest (unreleased) version of Tone.js should support using a SyncedSignal for
    // panning so we don't have to add an events like we currently do.
    // Using a SyncedSignal works for the frequency of an oscillator, just
    // not the pan of a panner. If we want to use it, we'd add a syncedPan property:
    // in the class constructor:
    //   syncedPan = new Tone.SyncedSignal(-1, "audioRange");
    // And connect it to the panner:
    //   this.syncedPan.connect(this.pan.pan);
    // And here in updateSyncedPan method we would update it with the latest duration:
    //   this.syncedPan.cancelScheduledValues(0);
    //   this.syncedPan.setValueAtTime(-1, 0);
    //   this.syncedPan.linearRampTo(1, this.duration, 0);
    // Finally the syncedPan should be disposed along with the panner in dispose()

    if (this.panScheduleId != null) {
      Tone.getTransport().clear(this.panScheduleId);
      this.panScheduleId = null;
    }

    const interval = this.duration / kStepCount;
    this.panScheduleId = Tone.getTransport().scheduleRepeat(time => {
      // This converts the absolute time we are passed as an argument
      // to the transport seconds at that time.
      const transportSecondsAtTime = Tone.getTransport().getSecondsAtTime(time);
      const fraction = transportSecondsAtTime / this.duration;
      // convert it -1 to 1 and make sure it is clamped between -1 and 1
      const currentPan = Math.max(-1, Math.min(1, -1 + fraction * 2));

      // Schedule a linear ramp to this value at this time
      // At time zero this should basically cause the pan to immediately jump to -1
      this.pan.pan.linearRampToValueAtTime(currentPan, time);
    }, interval, 0, this.duration);
  }

  updateEndPause() {
    if (this.endPauseScheduleId != null) {
      Tone.getTransport().clear(this.endPauseScheduleId);
      this.endPauseScheduleId = null;
    }
    this.loopGapScheduleIds.forEach(id => Tone.getTransport().clear(id));
    this.loopGapScheduleIds = [];
    if (Tone.getTransport().loop) {
      // If looping is enabled, we don't need to schedule an end pause. Instead each pass
      // ends with the "start" cue for the next one, spoken in the gap that updateLoopEnd
      // leaves before the loop wraps, so the word is over before the points begin again.
      // The callback runs ahead of `time`, so the cue is handed the remaining wait and
      // starts on the audio clock rather than on a timer.
      // A tone that is still sounding at the end of the points, such as a continuous
      // oscillator, would carry on through the gap, so the output is silenced for it.
      const transport = Tone.getTransport();
      this.loopGapScheduleIds = [
        transport.schedule((time) => {
          this.output.gain.rampTo(0, kOutputFadeTime, time);
          playCue("start", time - Tone.immediate());
        }, this.duration + kEndBuffer),
        transport.schedule((time) => {
          this.output.gain.rampTo(1, kOutputFadeTime, time);
        }, 0),
      ];
      return;
    }
    this.endPauseScheduleId = Tone.getTransport().schedule((time) => {
      Tone.getTransport().pause(time);
    }, this.duration + kEndBuffer);
  }

  /**
   * The loop runs past the end of the sonification by the length of the "start" cue,
   * which is spoken in that gap.
   */
  updateLoopEnd() {
    Tone.getTransport().loopEnd = this.duration + kEndBuffer + kStartCueTime;
  }

  dispose() {
    this.reset();
    Tone.getTransport().off("start", this.handleStart);
    Tone.getTransport().off("stop", this.handleStop);
    Tone.getTransport().off("pause", this.handlePause);
    Tone.getTransport().off("loop", this.handleLoop);
    this.pan.dispose();
    this.output.dispose();
  }

  addSchedulerDisposer(disposer: (() => void) | undefined) {
    if (disposer) {
      this.scheduledEventDisposers.push(disposer);
    }
  }

  disposeSchedulers() {
    this.scheduledEventDisposers.forEach(dispose => dispose());
    this.scheduledEventDisposers = [];
  }

  /**
   * Clean up all playback-related state: scheduler-created resources
   * and any in-progress audio cues.
   */
  private resetPlaybackState() {
    this.disposeSchedulers();
    cancelAllCues();
  }

  /**
   * Clear any existing events and schedule all of the relevant events.
   *
   * @returns
   */
  scheduleTransportEvents() {
    // Clear any previously scheduled events, this should have done already
    // But we do it again just to be safe.
    Tone.getTransport().cancel();

    // Dispose of scheduler resources, pending audio cue timeouts, and in-progress audio cues
    this.resetPlaybackState();

    // Call the scheduler first so it can set durationScale before endPause/pan use duration
    if (this.transportEventScheduler) {
      const disposer = this.transportEventScheduler.scheduleTransportEvents(this);
      this.addSchedulerDisposer(disposer);
    }

    // Schedule the transport to pause at the end of the duration if necessary
    this.updateEndPause();

    // Schedule the pan ramping
    this.updateSyncedPan();
  }

  //
  // Below are the actions that are triggered by the UI
  //

  setLooping(loop: boolean) {
    Tone.getTransport().loop = loop;
    // We keep a copy of the looping state in this manager so it can be observed
    this.looping = loop;
    // Update the end pause scheduling: either add it if we are not looping,
    // or remove it if we are looping.
    this.updateEndPause();

    // A loop runs on past the end of the points while the next pass's "start" cue is
    // spoken. If looping is turned off by then, the pause just scheduled can never fire.
    // Scheduled events fire on `seconds`, which runs kLookAheadTime ahead of what is
    // audible, so the last tone may still be ringing out: pause where the points end,
    // or at once if the listener is already past that.
    const transport = Tone.getTransport();
    const endOfPoints = this.duration + kEndBuffer;
    if (!loop && this.isPlaying && transport.seconds >= endOfPoints) {
      const now = Tone.immediate();
      const remaining = Math.max(0, endOfPoints - transport.getSecondsAtTime(now));
      cancelAllCues();
      transport.pause(now + remaining);
    }
  }

  playPause() {
    if (this.startPending) {
      // Play was already pressed and the transport is waiting out the "start" cue.
      return;
    }

    if (this.isEnded || this.isAtBeginning) {
      // Reset position to 0 before scheduling so any MobX reactions triggered by
      // scheduleTransportEvents (e.g. durationScale changes) see position=0
      // instead of a stale ended position.
      this.setPosition(0);

      // We call scheduleTransportEvents here to handle:
      // - the first time we are started
      // - when the speed is changed while it is stopped
      // - after a reset
      // If none of these things have happened, we could skip this step, but it
      // doesn't seem worth the complexity to try to track that state.
      this.scheduleTransportEvents();

      // Play the "start" cue here rather than on the transport's start event, which also
      // fires when resuming from a pause and when the speed changes. It has to follow
      // scheduleTransportEvents, which cancels any cue still playing.
      playCue("start");
      this.output.gain.rampTo(1, kOutputFadeTime);
      this.startPending = true;
      this.repositioning = false;

      // Restart from the beginning, using the second argument of 0
      // The start is put a little bit in the future, which helps Tone.js keep its
      // scheduling ahead of time, and far enough that the "start" cue has finished.
      Tone.getTransport().start(kStartAfterCueTime, 0);
      return;
    }

    if (this.isPaused) {
      // Note: if we were paused at the end, we would have handled that above.
      // See above for why we pass kStartDelayTime.
      // Because we aren't passing a second "offset" argument, start will resume
      // from the paused position.
      Tone.getTransport().start(kStartDelayTime);
      return;
    }

    if (this.isPlaying) {
      // Pause the transport immediately instead of scheduling it in the future
      Tone.getTransport().pause(Tone.immediate());
      return;
    }

    throw new Error(`Invalid transport state: ${this.state} and time: ${this.position}`);
  }

  setSpeed(newSpeed: number) {
    const originalState = this.state;
    const originalDuration = this.duration;

    this.speed = newSpeed;

    // In all cases we need to update the transport loop end to match the new duration
    this.updateLoopEnd();

    if (this.isStopped) {
      // We reschedule the transport events when playback starts after it has
      // been stopped, so we don't need to reschedule them here.
      // The position should be zero when stopped, so there is no need to update it.
      return;
    }

    const nowTime = Tone.now();
    let currentPosition = this.position;

    if (this.isPlaying) {
      // Stop the animation frame updates so they don't cause a flicker of the old
      // position. The animation will be restarted when the start event is received.
      this.stopAnimationFrame();

      // Pause the transport so we aren't rescheduling the events while it is playing.
      // This will trigger the updateState action, via the pauseHandler.
      // That event is delayed, it will not fire before the next line.
      // Below we restart the transport at the new position with the same nowTime
      // This appears to correctly prevent the pauseHandler from seeing the old position.
      Tone.getTransport().pause(nowTime);

      // Set the current position based on where we would have been at the old speed
      // This will be more accurate than using this.position which is only updated by the
      // animation frame while we are playing. And since nowTime includes the lookAhead,
      // the position updated by the animation frame will be behind what we want.
      currentPosition = Tone.getTransport().getSecondsAtTime(nowTime);
    }

    const oldFraction = currentPosition / originalDuration;
    const newPosition = oldFraction * this.duration;

    // Reschedule the tones at the new speed.
    // The Tone.js Transport has a built in way to change its speed, but our event
    // schedulers might want to change what sounds they schedule based on the speed.
    this.scheduleTransportEvents();

    if (originalState === "started") {
      // Restart playback at the new position.
      // We pass the nowTime so this start happens right after the pause above.
      // This nowTime includes the lookAhead time, so that should help the transport
      // handle all of the rescheduled events before they are supposed to sound.
      Tone.getTransport().start(nowTime, newPosition);
    } else if (originalState === "paused") {
      // If we were paused before, we start the transport at the newPosition and then
      // pause it again. This is an alternative to using:
      // Tone.getTransport().seconds = newPosition.
      // Internally, when paused, the "seconds =" approach changes the position by
      // calling setTicksAtTime. The time it uses is from its own call to `now()`.
      // This can be a little bit later than our nowTime above, so it might cause a glitch.
      this.repositioning = true;
      Tone.getTransport().start(nowTime, newPosition);
      Tone.getTransport().pause(nowTime);
    }

    // The position will eventually get updated correctly by the start listener when we
    // restart it above. But the change to this.speed above will trigger an immediate MobX
    // reaction.
    // The autorun reaction in the GraphSonification component uses the duration which is
    // computed from the speed to update the ROI adornment. So to prevent that autorun
    // from using the old position we update it here within this same action.
    this.setPosition(newPosition);
  }

  /**
   * Clean up everything that might be related to the current sonification:
   * - stop the playback
   * - clear all scheduled events
   * - dispose any objects created by the schedulers
   * - make sure the animation frame is stopped.
   */
  reset() {
    this.startPending = false;
    this.repositioning = false;
    Tone.getTransport().stop();
    Tone.getTransport().cancel();

    this.resetPlaybackState();
    this.output.gain.rampTo(1, kOutputFadeTime);
    this.setDurationScale(1);

    if (this.animationFrameId != null) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }
  }
}
