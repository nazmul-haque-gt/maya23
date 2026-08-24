/**
 * audio-recorder.js - Captures mic audio and converts to 16kHz 16-bit Mono PCM
 * for Gemini Live API WebSocket stream.
 */

class AudioRecorder {
  constructor(options = {}) {
    this.targetSampleRate = options.targetSampleRate || 16000;
    this.bufferSize = options.bufferSize || 2048;
    this.onAudioChunk = options.onAudioChunk || (() => {});
    this.onVolumeChange = options.onVolumeChange || (() => {});

    // Echo/Bluetooth gate: while the AI is speaking, mic chunks below this
    // RMS threshold (0-1) are treated as Bluetooth echo and dropped instead
    // of being sent upstream. Set via setEchoThreshold(). 0 = gate disabled.
    this.echoThreshold = options.echoThreshold || 0;
    this.isAiSpeaking = () => false; // overridden via setAiSpeakingCheck()

    // Whether to request native echo cancellation (and noise
    // suppression/AGC alongside it) on the next start(). This is OFF by
    // default because requesting it makes Android open the mic via a
    // call-style audio source, which also reroutes audio OUTPUT to the
    // phone earpiece/speaker instead of a connected Bluetooth device. It
    // should be turned ON (via setEchoCancellation(true)) specifically
    // when there is NO Bluetooth device connected -- in that situation
    // output is already going to the phone's own speaker, so there's no
    // Bluetooth routing to protect, and native echo cancellation is what
    // stops the phone hearing its own speaker output through the mic.
    this.echoCancellationEnabled = !!options.echoCancellation;

    // Whether to try to pin capture to the phone's built-in mic by exact
    // deviceId (see pickBuiltInMicDeviceId below). Set this to FALSE when
    // the app deliberately wants a connected Bluetooth device's mic
    // instead -- otherwise this safety net would fight against that
    // choice and keep pulling capture back to the phone.
    this.preferBuiltInMic = options.preferBuiltInMic !== false;

    this.audioContext = null;
    this.mediaStream = null;
    this.sourceNode = null;
    this.processorNode = null;
    this.analyserNode = null;
    this.isRecording = false;
    this.animFrameId = null;

    // --- Data Saver: adaptive silence gate ---
    // When enabled, mic chunks are only sent upstream while actual speech
    // is detected. Silence and steady background noise (fans, AC hum, etc.)
    // are skipped instead of being uploaded. This does NOT touch audio
    // quality -- speech itself is always sent unmodified at full quality.
    this.dataSaverEnabled = options.dataSaverEnabled !== false;
    this.noiseFloor = null; // adaptive ambient RMS estimate, learned live
    this.vadState = 'silent'; // 'silent' | 'active'
    this.hangoverMs = 0; // time spent quiet since speech was last detected
    this.activeElapsedMs = 0; // time spent continuously "active" since it started
    this.preBuffer = []; // [{ chunk, durationMs }] recent audio held while silent
    this.PRE_BUFFER_MAX_MS = 320;   // how much audio to keep "pre-roll" so speech onset isn't clipped
    this.HANGOVER_MAX_MS = 700;     // how long to keep streaming after speech stops (lets Gemini's own VAD see a clean end-of-turn, and avoids cutting trailing words)
    this.VOICE_MULTIPLIER = 2.2;    // a chunk counts as "speech" once it's this many times louder than the learned noise floor
    this.MIN_VOICE_RMS = 0.008;     // absolute floor so true digital silence never misfires
    this.NOISE_FLOOR_EMA = 0.06;    // how fast the noise floor adapts to changing background noise
    this.MAX_CONTINUOUS_ACTIVE_MS = 8000; // real speech almost always pauses within this long; a sound this loud this long without a single dip is treated as music/ringtone/TV, not a person talking
  }

  setDataSaverEnabled(enabled) {
    this.dataSaverEnabled = !!enabled;
    if (!this.dataSaverEnabled) {
      // Flush any pending pre-buffer and reset state so nothing gets stuck
      this.vadState = 'active';
      this.preBuffer = [];
    }
  }


  // Called by app wiring so the recorder knows when the AI's audio is
  // currently playing (used to decide whether the echo gate applies).
  setAiSpeakingCheck(fn) {
    this.isAiSpeaking = typeof fn === 'function' ? fn : () => false;
  }

  // Threshold is 0-1 (same scale as the volume meter). 0 disables the gate.
  setEchoThreshold(value) {
    this.echoThreshold = Math.max(0, Math.min(1, Number(value) || 0));
  }

  // Adaptive silence gate for the "Save Mobile Data" setting. Decides
  // per-chunk whether to actually call this.onAudioChunk(). Learns the
  // room's background noise level live (so a fan or AC hum doesn't get
  // mistaken for speech), keeps a small pre-roll buffer so the very start
  // of a word is never clipped, and keeps streaming for a short "hangover"
  // window after speech stops so trailing sounds and Gemini's own
  // end-of-turn detection aren't disrupted.
  _processDataSaverGate(inputData, base64Chunk, chunkDurationMs) {
    let sumSquares = 0;
    for (let i = 0; i < inputData.length; i++) {
      sumSquares += inputData[i] * inputData[i];
    }
    const rms = Math.sqrt(sumSquares / inputData.length);

    if (this.noiseFloor === null) {
      this.noiseFloor = rms;
    }

    const voiceThreshold = Math.max(this.noiseFloor * this.VOICE_MULTIPLIER, this.MIN_VOICE_RMS);
    const isSpeechLike = rms > voiceThreshold;

    if (this.vadState === 'silent') {
      // Slowly track the ambient noise floor only while we're confident
      // it's just background noise (not speech).
      this.noiseFloor = (1 - this.NOISE_FLOOR_EMA) * this.noiseFloor + this.NOISE_FLOOR_EMA * rms;

      if (isSpeechLike) {
        // Speech just started: flush the pre-roll buffer first so the
        // beginning of the word isn't lost, then start streaming live.
        this.vadState = 'active';
        this.hangoverMs = 0;
        this.activeElapsedMs = 0;
        for (const buffered of this.preBuffer) {
          this.onAudioChunk(buffered.chunk);
        }
        this.preBuffer = [];
        this.onAudioChunk(base64Chunk);
      } else {
        // Keep a rolling short pre-roll buffer in case speech starts next.
        this.preBuffer.push({ chunk: base64Chunk, durationMs: chunkDurationMs });
        let totalMs = this.preBuffer.reduce((sum, c) => sum + c.durationMs, 0);
        while (totalMs > this.PRE_BUFFER_MAX_MS && this.preBuffer.length > 0) {
          totalMs -= this.preBuffer.shift().durationMs;
        }
      }
    } else {
      // Currently 'active' (actively streaming): always send, whether this
      // particular chunk is loud or a brief quiet gap mid-sentence.
      this.onAudioChunk(base64Chunk);
      this.activeElapsedMs += chunkDurationMs;

      if (isSpeechLike) {
        this.hangoverMs = 0;
      } else {
        this.hangoverMs += chunkDurationMs;
        if (this.hangoverMs >= this.HANGOVER_MAX_MS) {
          // User has been quiet long enough -- go back to gating, and
          // reset the noise floor estimate from this fresh quiet chunk.
          this.vadState = 'silent';
          this.noiseFloor = rms;
          this.hangoverMs = 0;
          this.activeElapsedMs = 0;
        }
      }

      // Real speech almost always has a natural pause (breath, end of a
      // sentence) within several seconds. A loud sound that NEVER dips
      // that whole time -- a song, a ringtone, a TV left on -- is very
      // unlikely to be a person talking. Cut it off and start treating it
      // as background noise instead of continuing to upload it.
      if (this.activeElapsedMs >= this.MAX_CONTINUOUS_ACTIVE_MS) {
        this.vadState = 'silent';
        this.noiseFloor = rms;
        this.hangoverMs = 0;
        this.activeElapsedMs = 0;
      }
    }
  }

  // Takes effect on the NEXT start() call -- if a stream is already open,
  // callers must stop() and start() again to actually apply the change
  // (Android fixes the audio source type for the lifetime of a stream).
  setEchoCancellation(enabled) {
    this.echoCancellationEnabled = !!enabled;
  }

  // Takes effect on the NEXT start() call, same caveat as above.
  setPreferBuiltInMic(enabled) {
    this.preferBuiltInMic = !!enabled;
  }

  // Looks for a concrete (non-virtual) audio input device whose label does
  // NOT look like a Bluetooth/wireless mic. Device labels are only
  // populated by the browser AFTER mic permission has been granted at
  // least once, so this must be called after an initial getUserMedia().
  // Returns null if no confident match is found (caller should then just
  // keep whatever default stream it already has).
  async pickBuiltInMicDeviceId() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter(d => d.kind === 'audioinput');
      const looksBluetooth = (label) => /bluetooth|wireless|headset|hands-?free|hfp|airpods|earbud/i.test(label || '');
      // Skip virtual "default"/"communications" entries -- on Android these
      // are aliases that silently follow whatever the OS communication
      // device currently is (which may be Bluetooth), so picking one of
      // these would defeat the whole point of pinning a specific device.
      const isVirtual = (id) => id === 'default' || id === 'communications';
      const candidate = inputs.find(d => !isVirtual(d.deviceId) && d.label && !looksBluetooth(d.label));
      return candidate ? candidate.deviceId : null;
    } catch (e) {
      console.warn('AudioRecorder: could not enumerate audio input devices', e);
      return null;
    }
  }

  async start() {
    if (this.isRecording) return;

    // Reset the data-saver gate state for a clean start each session.
    this.noiseFloor = null;
    this.vadState = 'silent';
    this.hangoverMs = 0;
    this.activeElapsedMs = 0;
    this.preBuffer = [];

    try {
      const baseConstraints = {
        channelCount: 1,
        // See echoCancellationEnabled above: dynamically ON when there's no
        // Bluetooth device to protect the output route for, OFF when there
        // is (so Android doesn't reroute Bluetooth playback to the phone
        // speaker). Mirrored across all three since Android ties them to
        // the same underlying audio-source decision.
        echoCancellation: this.echoCancellationEnabled,
        noiseSuppression: this.echoCancellationEnabled,
        autoGainControl: this.echoCancellationEnabled
      };

      // Step 1: open a generic mic stream first. This is required to
      // unlock real device labels for enumerateDevices() below (Chromium
      // returns blank labels until permission has been granted at least
      // once in this session).
      let stream = await navigator.mediaDevices.getUserMedia({ audio: baseConstraints });

      // Step 2: try to pin capture to the phone's built-in mic specifically,
      // by exact deviceId. This is independent of (and a safety net on top
      // of) any native Android AudioManager routing -- even if a Bluetooth
      // headset is connected and still available to the OS/other apps,
      // ONLY audio from this explicit device gets read into this stream
      // and sent to Gemini. Skipped entirely when preferBuiltInMic is
      // false (the app deliberately wants the Bluetooth device's own mic
      // instead, and pinning the phone mic here would fight that choice).
      if (this.preferBuiltInMic) {
        const builtInId = await this.pickBuiltInMicDeviceId();
        if (builtInId) {
          try {
            const pinnedStream = await navigator.mediaDevices.getUserMedia({
              audio: { ...baseConstraints, deviceId: { exact: builtInId } }
            });
            stream.getTracks().forEach(t => t.stop());
            stream = pinnedStream;
            console.log('AudioRecorder: pinned capture to built-in mic device', builtInId);
            if (window.logDiag) window.logDiag('🎙️ Mic capture pinned to the phone\'s built-in microphone (any connected Bluetooth mic stays available to the OS, but is not used here).');
          } catch (pinErr) {
            console.warn('AudioRecorder: failed to pin built-in mic device, using default input', pinErr);
            if (window.logDiag) window.logDiag(`⚠️ Could not pin the built-in mic (${pinErr.message}); falling back to the default input device.`);
          }
        } else if (window.logDiag) {
          window.logDiag('⚠️ Could not identify a built-in mic by device label; using the default input device.');
        }
      } else if (window.logDiag) {
        window.logDiag('🎧 Not pinning the built-in mic -- using whichever device the native audio route currently has active (expected: the connected Bluetooth mic).');
      }

      this.mediaStream = stream;

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioContext = new AudioCtx();

      if (this.audioContext.state === 'suspended') {
        await this.audioContext.resume();
      }

      this.sourceNode = this.audioContext.createMediaStreamSource(this.mediaStream);

      // Analyser for UI Visualizer
      this.analyserNode = this.audioContext.createAnalyser();
      this.analyserNode.fftSize = 256;
      this.analyserNode.smoothingTimeConstant = 0.8;
      this.sourceNode.connect(this.analyserNode);

      // ScriptProcessor for real-time PCM chunk downsampling
      this.processorNode = this.audioContext.createScriptProcessor(this.bufferSize, 1, 1);
      
      this.processorNode.onaudioprocess = (e) => {
        if (!this.isRecording) return;
        const inputData = e.inputBuffer.getChannelData(0);
        const inputSampleRate = this.audioContext.sampleRate;
        const chunkDurationMs = (inputData.length / inputSampleRate) * 1000;

        // Bluetooth echo gate: while the AI is speaking, drop mic chunks
        // quieter than the user-set threshold (likely echo of the AI's
        // own voice coming back through the Bluetooth mic). This check
        // always takes priority over the data-saver gate below.
        if (this.echoThreshold > 0 && this.isAiSpeaking()) {
          let sumSquares = 0;
          for (let i = 0; i < inputData.length; i++) {
            sumSquares += inputData[i] * inputData[i];
          }
          const rms = Math.sqrt(sumSquares / inputData.length);
          if (rms < this.echoThreshold) {
            return; // treat as echo, don't send this chunk upstream
          }
        }

        // Resample to 16000 Hz
        const downsampled = this.downsampleBuffer(inputData, inputSampleRate, this.targetSampleRate);
        const pcm16 = this.floatTo16BitPCM(downsampled);

        // Convert to Base64
        const base64Chunk = this.arrayBufferToBase64(pcm16.buffer);

        if (!this.dataSaverEnabled) {
          this.onAudioChunk(base64Chunk);
          return;
        }

        this._processDataSaverGate(inputData, base64Chunk, chunkDurationMs);
      };

      this.sourceNode.connect(this.processorNode);
      this.processorNode.connect(this.audioContext.destination);

      this.isRecording = true;
      this.startVolumeMonitoring();
      console.log('AudioRecorder started, input sample rate:', this.audioContext.sampleRate, 'target:', this.targetSampleRate);
      return true;
    } catch (err) {
      console.error('Failed to start AudioRecorder:', err);
      this.stop();
      throw err;
    }
  }

  stop() {
    this.isRecording = false;

    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }

    if (this.processorNode) {
      this.processorNode.disconnect();
      this.processorNode.onaudioprocess = null;
      this.processorNode = null;
    }

    if (this.analyserNode) {
      this.analyserNode.disconnect();
      this.analyserNode = null;
    }

    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }

    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach(t => t.stop());
      this.mediaStream = null;
    }

    if (this.audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }

    this.onVolumeChange(0);
    console.log('AudioRecorder stopped');
  }

  startVolumeMonitoring() {
    const dataArray = new Uint8Array(this.analyserNode.frequencyBinCount);
    const update = () => {
      if (!this.isRecording || !this.analyserNode) return;
      this.analyserNode.getByteFrequencyData(dataArray);

      let sum = 0;
      for (let i = 0; i < dataArray.length; i++) {
        sum += dataArray[i];
      }
      const avg = sum / dataArray.length;
      const normalized = Math.min(1.0, avg / 128);
      this.onVolumeChange(normalized);

      this.animFrameId = requestAnimationFrame(update);
    };
    update();
  }

  downsampleBuffer(buffer, inputSampleRate, outputSampleRate) {
    if (inputSampleRate === outputSampleRate) {
      return buffer;
    }
    if (inputSampleRate < outputSampleRate) {
      return buffer;
    }
    const sampleRateRatio = inputSampleRate / outputSampleRate;
    const newLength = Math.round(buffer.length / sampleRateRatio);
    const result = new Float32Array(newLength);
    let offsetResult = 0;
    let offsetBuffer = 0;

    while (offsetResult < result.length) {
      const nextOffsetBuffer = Math.round((offsetResult + 1) * sampleRateRatio);
      let accum = 0;
      let count = 0;
      for (let i = offsetBuffer; i < nextOffsetBuffer && i < buffer.length; i++) {
        accum += buffer[i];
        count++;
      }
      result[offsetResult] = count > 0 ? accum / count : 0;
      offsetResult++;
      offsetBuffer = nextOffsetBuffer;
    }
    return result;
  }

  floatTo16BitPCM(input) {
    const output = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      output[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
    }
    return output;
  }

  arrayBufferToBase64(buffer) {
    let binary = '';
    const bytes = new Uint8Array(buffer);
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
  }
}

window.AudioRecorder = AudioRecorder;
