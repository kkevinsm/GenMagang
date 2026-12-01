import { Mp3Encoder } from "@breezystack/lamejs";

export interface ClientAudioChunk {
  blob: Blob;
  startSec: number;
  durationSec: number;
}

export interface ClientSplitResult {
  chunks: ClientAudioChunk[];
  totalDurationSec: number;
  enhanced?: boolean;
}

export interface ClientExtractOptions {
  enhanceAudio?: boolean;
}

const TARGET_SAMPLE_RATE = 16000;
const MP3_KBPS = 32;
/** 10 menit @ 32 kbps = ~2,4 MB (aman di bawah batas 4,5 MB Vercel Serverless). */
export const CLIENT_CHUNK_SEC = 10 * 60;
const SINGLE_CHUNK_MAX_SEC = 12 * 60;

/**
 * Tingkatkan kejernihan suara pembicara (EQ vokal + kompresor via OfflineAudioContext,
 * lalu soft noise gate adaptif + dynamic speech leveling untuk pembicara jauh/pelan).
 */
async function enhanceSpeechChunk(samples: Float32Array, sampleRate: number): Promise<Float32Array> {
  let processed = samples;

  const OfflineCtx =
    typeof window !== "undefined"
      ? window.OfflineAudioContext ||
        ((window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
          .webkitOfflineAudioContext)
      : undefined;

  if (OfflineCtx && samples.length > 0) {
    try {
      const offline = new OfflineCtx(1, samples.length, sampleRate);
      const srcBuf = offline.createBuffer(1, samples.length, sampleRate);
      srcBuf.getChannelData(0).set(samples);

      const source = offline.createBufferSource();
      source.buffer = srcBuf;

      // 1. High-pass 85 Hz: buang dengung AC, kipas, dan getaran meja
      const highpass = offline.createBiquadFilter();
      highpass.type = "highpass";
      highpass.frequency.value = 85;
      highpass.Q.value = 0.707;

      // 2. Kurangi resonansi ruangan boxy di ~280 Hz
      const mudCut = offline.createBiquadFilter();
      mudCut.type = "peaking";
      mudCut.frequency.value = 280;
      mudCut.Q.value = 1.2;
      mudCut.gain.value = -2.5;

      // 3. Boost kejelasan konsonan & vokal di ~3 kHz
      const presence = offline.createBiquadFilter();
      presence.type = "peaking";
      presence.frequency.value = 3000;
      presence.Q.value = 1.1;
      presence.gain.value = 3.0;

      // 4. Low-pass 7.2 kHz: buang desis tajam frekuensi tinggi
      const lowpass = offline.createBiquadFilter();
      lowpass.type = "lowpass";
      lowpass.frequency.value = Math.min(7200, sampleRate * 0.45);
      lowpass.Q.value = 0.707;

      // 5. Kompresor dinamika untuk meratakan puncak suara dekat mikrofon
      const compressor = offline.createDynamicsCompressor();
      compressor.threshold.value = -24;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.008;
      compressor.release.value = 0.18;

      source.connect(highpass);
      highpass.connect(mudCut);
      mudCut.connect(presence);
      presence.connect(lowpass);
      lowpass.connect(compressor);
      compressor.connect(offline.destination);

      source.start(0);
      const rendered = await offline.startRendering();
      processed = new Float32Array(rendered.getChannelData(0));
    } catch {
      processed = new Float32Array(samples);
    }
  } else {
    processed = new Float32Array(samples);
  }

  // Tahap 2: Soft Noise Gate adaptif + Dynamic Speech Leveling (AGC)
  const frameSize = Math.max(1, Math.floor(sampleRate * 0.02)); // 20 ms
  const numFrames = Math.ceil(processed.length / frameSize);
  const frameRms = new Float32Array(numFrames);

  for (let f = 0; f < numFrames; f++) {
    const start = f * frameSize;
    const end = Math.min(processed.length, start + frameSize);
    let sumSq = 0;
    for (let i = start; i < end; i++) {
      const v = processed[i];
      sumSq += v * v;
    }
    frameRms[f] = Math.sqrt(sumSq / Math.max(1, end - start));
  }

  // Estimasi noise floor dari persentil ke-15 frame RMS
  const sortedRms = Array.from(frameRms).sort((a, b) => a - b);
  const noiseFloor = sortedRms[Math.floor(sortedRms.length * 0.15)] || 0.001;
  const gateOpenThreshold = Math.max(noiseFloor * 1.7, 0.004);
  const targetSpeechRms = 0.16; // ~ -16 dBFS
  const maxGain = 6.0; // maks +15.5 dB agar noise tidak ikut membesar ekstrem
  const minGateGain = 0.32; // -10 dB saat jeda (soft gate, tidak memotong ujung kata)

  let smoothedGain = 1.0;
  for (let f = 0; f < numFrames; f++) {
    const rms = frameRms[f];
    let desiredGain: number;

    if (rms < gateOpenThreshold) {
      const ratio = gateOpenThreshold > 0 ? rms / gateOpenThreshold : 0;
      desiredGain = minGateGain + (1.0 - minGateGain) * ratio * ratio;
    } else {
      desiredGain = Math.min(maxGain, Math.max(0.5, targetSpeechRms / Math.max(rms, 1e-5)));
    }

    // Smoothing cepat saat suara masuk, halus saat turun/jeda
    const alpha = desiredGain < smoothedGain ? 0.35 : 0.12;
    smoothedGain += (desiredGain - smoothedGain) * alpha;

    const start = f * frameSize;
    const end = Math.min(processed.length, start + frameSize);
    for (let i = start; i < end; i++) {
      const amplified = processed[i] * smoothedGain;
      // Soft limiter agar tidak clipping
      processed[i] = Math.abs(amplified) > 0.92 ? Math.tanh(amplified) * 0.95 : amplified;
    }
  }

  return processed;
}

function mixDownAndResampleTo16k(buffer: AudioBuffer): Float32Array {
  const length = buffer.length;
  const numChannels = buffer.numberOfChannels;
  const mono = new Float32Array(length);

  for (let ch = 0; ch < numChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += data[i] / numChannels;
    }
  }

  if (buffer.sampleRate === TARGET_SAMPLE_RATE) {
    return mono;
  }

  const ratio = buffer.sampleRate / TARGET_SAMPLE_RATE;
  const outLength = Math.max(1, Math.floor(length / ratio));
  const resampled = new Float32Array(outLength);

  for (let i = 0; i < outLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(length, Math.floor((i + 1) * ratio));
    if (end <= start) {
      resampled[i] = mono[start] ?? 0;
    } else {
      let sum = 0;
      for (let j = start; j < end; j++) {
        sum += mono[j];
      }
      resampled[i] = sum / (end - start);
    }
  }
  return resampled;
}

function encodeSamplesToMp3Blob(samples: Float32Array, startSample: number, endSample: number): Blob {
  const encoder = new Mp3Encoder(1, TARGET_SAMPLE_RATE, MP3_KBPS);
  const blockSize = 1152 * 20;
  const int16Block = new Int16Array(blockSize);
  const mp3Parts: Uint8Array<ArrayBuffer>[] = [];

  for (let pos = startSample; pos < endSample; pos += blockSize) {
    const count = Math.min(blockSize, endSample - pos);
    for (let i = 0; i < count; i++) {
      const s = Math.max(-1, Math.min(1, samples[pos + i]));
      int16Block[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    const slice = count === blockSize ? int16Block : int16Block.subarray(0, count);
    const encoded = encoder.encodeBuffer(slice);
    if (encoded.length > 0) {
      mp3Parts.push(new Uint8Array(encoded));
    }
  }

  const flushed = encoder.flush();
  if (flushed.length > 0) {
    mp3Parts.push(new Uint8Array(flushed));
  }

  return new Blob(mp3Parts, { type: "audio/mp3" });
}

export async function encodeMonoSamplesToMp3Chunks(
  samples: Float32Array,
  sampleRate: number,
  chunkSec = CLIENT_CHUNK_SEC,
  onProgress?: (percent: number, message: string) => void,
  options?: ClientExtractOptions
): Promise<ClientSplitResult> {
  const enhanceAudio = Boolean(options?.enhanceAudio);
  const totalDurationSec = samples.length / sampleRate;
  const effectiveChunkSec = totalDurationSec <= SINGLE_CHUNK_MAX_SEC ? Math.ceil(totalDurationSec) + 1 : chunkSec;
  const samplesPerChunk = Math.max(sampleRate, Math.floor(effectiveChunkSec * sampleRate));
  const totalChunks = Math.max(1, Math.ceil(samples.length / samplesPerChunk));
  const chunks: ClientAudioChunk[] = [];

  for (let i = 0; i < totalChunks; i++) {
    const startSample = i * samplesPerChunk;
    const endSample = Math.min(samples.length, (i + 1) * samplesPerChunk);
    const startSec = startSample / sampleRate;
    const durationSec = (endSample - startSample) / sampleRate;

    let chunkSamples: Float32Array;
    if (enhanceAudio) {
      onProgress?.(
        Math.round(10 + ((i + 0.25) / totalChunks) * 15),
        `Menjernihkan suara & mengurangi noise bagian ${i + 1}/${totalChunks}...`
      );
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      chunkSamples = await enhanceSpeechChunk(samples.subarray(startSample, endSample), sampleRate);
    } else {
      chunkSamples = samples.subarray(startSample, endSample);
    }

    onProgress?.(
      Math.round(10 + ((i + 0.65) / totalChunks) * 15),
      `Mengompresi audio bagian ${i + 1}/${totalChunks} di browser...`
    );

    // Beri napas ke event loop browser agar UI tidak freeze saat encoding
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const blob = encodeSamplesToMp3Blob(chunkSamples, 0, chunkSamples.length);
    chunks.push({ blob, startSec, durationSec });
  }

  return { chunks, totalDurationSec, enhanced: enhanceAudio };
}

/**
 * Mengekstrak jalur audio dari video/audio langsung di browser (Web Audio API),
 * opsional menjernihkan suara (Audio Enhancement), dan memecahnya menjadi potongan MP3.
 */
export async function extractAudioChunksInBrowser(
  file: File,
  onProgress?: (percent: number, message: string) => void,
  options?: ClientExtractOptions
): Promise<ClientSplitResult> {
  let AudioCtx: typeof AudioContext | undefined = window.AudioContext;
  if (!AudioCtx && "webkitAudioContext" in window) {
    const candidate = window.webkitAudioContext;
    if (typeof candidate === "function") {
      AudioCtx = candidate as typeof AudioContext;
    }
  }
  if (!AudioCtx) {
    throw new Error("Browser tidak mendukung Web Audio API untuk ekstraksi audio.");
  }

  onProgress?.(5, `Membaca berkas media (${(file.size / 1024 / 1024).toFixed(1)} MB) di browser...`);
  const arrayBuffer = await file.arrayBuffer();

  let ctx: AudioContext;
  try {
    ctx = new AudioCtx({ sampleRate: TARGET_SAMPLE_RATE });
  } catch {
    ctx = new AudioCtx();
  }

  try {
    onProgress?.(
      10,
      options?.enhanceAudio
        ? "Mengekstrak & menyiapkan audio enhancement di browser..."
        : "Mengekstrak jalur audio dari media di browser..."
    );
    const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
    const mono16k = mixDownAndResampleTo16k(audioBuffer);
    return await encodeMonoSamplesToMp3Chunks(mono16k, TARGET_SAMPLE_RATE, CLIENT_CHUNK_SEC, onProgress, options);
  } finally {
    await ctx.close().catch(() => {});
  }
}
