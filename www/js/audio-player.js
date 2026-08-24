/**
 * audio-player.js - Plays 24kHz 16-bit PCM audio chunks from Gemini Live API
 * with instant Barge-in (stop and flush) support.
 */

class AudioPlayer {
  constructor(options = {}) {
    // This is the rate Gemini's audio actually arrives at -- fixed by the
    // API, not something we choose. It is NOT the rate we run the
    // AudioContext at (see initAudioContext below).
    this.sourceSampleRate = options.sampleRate || 24000;
    this.onVolumeChange = options.onVolumeChange || (() => {});
    this.onPlaybackEnded = options.onPlaybackEnded || (() => {});
    
    this.audioContext = null;
    this.analyserNode = null;
    this.gainNode = null;
    this.nextPlayTime = 0;
    this.activeSources = new Set();
    this.isPlaying = false;
    this.animFrameId = null;
  }

  async initAudioContext() {
    if (!this.audioContext || this.audioContext.state === 'closed') {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      // IMPORTANT: do NOT force sampleRate here. Forcing the context to
      // Gemini's 24kHz source rate means Android's own audio HAL has to
      // resample from 24kHz to whatever the actual output device wants
      // (48kHz for the phone speaker, 44.1kHz on many Bluetooth A2DP
      // sinks, etc). That HAL-level resample is inconsistent across
      // output routes -- some devices' Bluetooth A2DP resampling path in
      // particular does a poor job on non-standard source rates and
      // introduces a metallic/aliased "radio" artifact. Letting the
      // context run at the device's own native rate, and resampling
      // Gemini's PCM ourselves in JS (see playChunkBase64 below), means
      // Web Audio always hands the OS audio that's already at its native
      // rate -- no OS-level resample needed at all, regardless of which
      // output route is active.
      this.audioContext = new AudioCtx();
      
      this.analyserNode = this.audioContext.createAnalyser();
      this.analyserNode.fftSize = 256;
      this.analyserNode.smoothingTimeConstant = 0.7;

      this.gainNode = this.audioContext.createGain();
      this.gainNode.gain.value = 1.0;

      this.gainNode.connect(this.analyserNode);
      this.analyserNode.connect(this.audioContext.destination);

      this.startVolumeMonitoring();
    }

    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }
  }

  // Simple linear-interpolation resampler. Not as pristine as a proper
  // sinc/polyphase resampler, but for 24kHz speech content the difference
  // is inaudible, it's cheap enough to run on the main thread per chunk,
  // and critically it's CONSISTENT -- the same quality regardless of
  // which output device Android ends up using, unlike leaving this to the
  // OS/HAL.
  resampleFloat32(input, inputRate, outputRate) {
    if (inputRate === outputRate || input.length === 0) return input;
    const ratio = outputRate / inputRate;
    const outLength = Math.max(1, Math.round(input.length * ratio));
    const output = new Float32Array(outLength);
    const lastIndex = input.length - 1;
    for (let i = 0; i < outLength; i++) {
      const srcPos = i / ratio;
      const srcIndexFloor = Math.floor(srcPos);
      const srcIndexCeil = Math.min(srcIndexFloor + 1, lastIndex);
      const frac = srcPos - srcIndexFloor;
      output[i] = input[srcIndexFloor] * (1 - frac) + input[srcIndexCeil] * frac;
    }
    return output;
  }

  async playChunkBase64(base64Data) {
    try {
      await this.initAudioContext();
      const pcm16 = this.base64ToInt16Array(base64Data);
      let float32 = this.int16ToFloat32(pcm16);

      const outRate = this.audioContext.sampleRate;
      if (outRate !== this.sourceSampleRate) {
        float32 = this.resampleFloat32(float32, this.sourceSampleRate, outRate);
      }

      const audioBuffer = this.audioContext.createBuffer(1, float32.length, outRate);
      audioBuffer.getChannelData(0).set(float32);

      const source = this.audioContext.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(this.gainNode);

      const now = this.audioContext.currentTime;
      // Schedule seamless continuous playback
      const startTime = Math.max(now, this.nextPlayTime);
      source.start(startTime);
      this.nextPlayTime = startTime + audioBuffer.duration;

      this.activeSources.add(source);
      this.isPlaying = true;

      source.onended = () => {
        this.activeSources.delete(source);
        if (this.activeSources.size === 0 && this.audioContext && this.audioContext.currentTime >= this.nextPlayTime - 0.05) {
          this.isPlaying = false;
          this.onPlaybackEnded();
        }
      };
    } catch (err) {
      console.error('AudioPlayer playChunk error:', err);
    }
  }

  /**
   * CRITICAL BARGE-IN FEATURE:
   * Instantly stops all currently playing and queued audio sources,
   * resets the timeline, and flushes buffers.
   */
  stopAndFlush() {
    console.log('⚡ Barge-in triggered: Stopping all active audio playback');
    for (const source of this.activeSources) {
      try {
        source.stop();
        source.disconnect();
      } catch (e) {
        // Source may have already finished
      }
    }
    this.activeSources.clear();

    if (this.audioContext) {
      this.nextPlayTime = this.audioContext.currentTime;
    }
    this.isPlaying = false;
    this.onVolumeChange(0);
    this.onPlaybackEnded();
  }

  startVolumeMonitoring() {
    const dataArray = new Uint8Array(this.analyserNode.frequencyBinCount);
    const update = () => {
      if (this.analyserNode) {
        this.analyserNode.getByteFrequencyData(dataArray);
        let sum = 0;
        for (let i = 0; i < dataArray.length; i++) {
          sum += dataArray[i];
        }
        const avg = sum / dataArray.length;
        const normalized = this.isPlaying ? Math.min(1.0, avg / 100) : 0;
        this.onVolumeChange(normalized);
      }
      this.animFrameId = requestAnimationFrame(update);
    };
    update();
  }

  base64ToInt16Array(base64) {
    const binary = window.atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Int16Array(bytes.buffer);
  }

  int16ToFloat32(int16) {
    const float32 = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] < 0 ? int16[i] / 0x8000 : int16[i] / 0x7FFF;
    }
    return float32;
  }

  close() {
    this.stopAndFlush();
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
    if (this.audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
  }
}

window.AudioPlayer = AudioPlayer;
