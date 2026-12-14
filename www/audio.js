`
Cat-Printer: Polyphonic MP3/WAV/OGG Melody Extractor & Stepper Sequencer
Pure Web Audio API + Radix-2 FFT + Spectral Center Isolation + Harmonic Salience + Viterbi Tracking.
`;

'use strict';

class PrinterAudioEngine {
    static SAMPLE_RATE = 16000;
    static FFT_SIZE = 2048;
    static STEP_BASE = 2400; // Approximate steps/sec * speed for SC03h
    static MIN_MIDI = 36;    // C2 (~65 Hz)
    static MAX_MIDI = 96;    // C7 (~2093 Hz)

    static BANDS = {
        melody: { minMidi: 52, maxMidi: 86, minHz: 165, maxHz: 1200 }, // E3..D6 (vocals / main lead)
        bass:   { minMidi: 36, maxMidi: 60, minHz: 65,  maxHz: 265  }, // C2..C4
        high:   { minMidi: 64, maxMidi: 96, minHz: 330, maxHz: 2100 }, // E4..C7
        full:   { minMidi: 40, maxMidi: 90, minHz: 82,  maxHz: 1500 }  // E2..F#6
    };

    constructor() {
        this.audioCtx = null;
        this.fileName = '';
        this.duration = 0;
        /** @type {Float32Array | null} */
        this.midSamples = null;
        /** @type {Float32Array | null} */
        this.sideSamples = null;
        this.isStereo = false;
        /** @type {Float32Array | null} */
        this.waveformPeaks = null;
        /** @type {Array<{time: number, midi: number, freq: number, strength: number, rms: number}>} */
        this.rawFrames = [];
        this.frameStep = 0.025; // 25ms (40 fps)
        this.baseK = 440 * 20;
        this.peakStrength = 0.001;

        this.settings = {
            band: 'melody',
            centerFocus: true, // Spectral center (Mid - alpha*Side) vocal/lead isolation
            transpose: 0,
            sensitivity: 22,   // 4..65 (%) salience/energy gate
            tempo: 1.0,
            minNoteMs: 100,    // 0..500 ms minimum note duration (0 = raw 25ms resolution)
            startSec: 0,
            endSec: 30
        };

        /** @type {Array<{start: number, end: number, speed: number, freq: number, midi: number, steps: number, pauseMs: number}>} */
        this.notes = [];

        this._previewPlaying = false;
        this._previewStopFn = null;
        this._previewRaf = null;
        this.playheadSec = null;

        // Precompute Hann window and bit-reversal table for FFT_SIZE=2048
        const N = PrinterAudioEngine.FFT_SIZE;
        this._hann = new Float32Array(N);
        for (let i = 0; i < N; i++) {
            this._hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (N - 1)));
        }
        this._bitRev = new Uint32Array(N);
        const bits = Math.log2(N);
        for (let i = 0; i < N; i++) {
            let r = 0, x = i;
            for (let b = 0; b < bits; b++) {
                r = (r << 1) | (x & 1);
                x >>= 1;
            }
            this._bitRev[i] = r;
        }
        this._cosTable = new Float32Array(N / 2);
        this._sinTable = new Float32Array(N / 2);
        for (let i = 0; i < N / 2; i++) {
            const ang = (-2 * Math.PI * i) / N;
            this._cosTable[i] = Math.cos(ang);
            this._sinTable[i] = Math.sin(ang);
        }
        this._fftRe = new Float32Array(N);
        this._fftIm = new Float32Array(N);
        this._sideRe = new Float32Array(N);
        this._sideIm = new Float32Array(N);
    }

    _ensureContext() {
        if (!this.audioCtx) {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            this.audioCtx = new Ctx();
        }
        if (this.audioCtx.state === 'suspended') {
            this.audioCtx.resume();
        }
        return this.audioCtx;
    }

    _fft(re, im) {
        const N = re.length;
        const bitRev = this._bitRev;
        for (let i = 0; i < N; i++) {
            const j = bitRev[i];
            if (j > i) {
                let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
                tmp = im[i]; im[i] = im[j]; im[j] = tmp;
            }
        }
        const cosT = this._cosTable;
        const sinT = this._sinTable;
        for (let size = 2; size <= N; size <<= 1) {
            const half = size >> 1;
            const tableStep = N / size;
            for (let i = 0; i < N; i += size) {
                for (let j = 0, k = 0; j < half; j++, k += tableStep) {
                    const idx1 = i + j;
                    const idx2 = idx1 + half;
                    const wr = cosT[k];
                    const wi = sinT[k];
                    const tr = wr * re[idx2] - wi * im[idx2];
                    const ti = wr * im[idx2] + wi * re[idx2];
                    re[idx2] = re[idx1] - tr;
                    im[idx2] = im[idx1] - ti;
                    re[idx1] += tr;
                    im[idx1] += ti;
                }
            }
        }
    }

    async loadFile(file) {
        this.stopPreview();
        const ctx = this._ensureContext();
        const arrayBuf = await file.arrayBuffer();
        const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));

        this.fileName = file.name;
        this.duration = decoded.duration;
        this.isStereo = decoded.numberOfChannels >= 2;

        // Resample preserving stereo (up to 2 channels) so we can compute Mid/Side
        const channels = this.isStereo ? 2 : 1;
        const targetLen = Math.max(1, Math.floor(decoded.duration * PrinterAudioEngine.SAMPLE_RATE));
        const offline = new OfflineAudioContext(channels, targetLen, PrinterAudioEngine.SAMPLE_RATE);
        const src = offline.createBufferSource();
        src.buffer = decoded;
        src.connect(offline.destination);
        src.start(0);
        const rendered = await offline.startRendering();

        if (this.isStereo) {
            const L = rendered.getChannelData(0);
            const R = rendered.getChannelData(1);
            const mid = new Float32Array(L.length);
            const side = new Float32Array(L.length);
            for (let i = 0; i < L.length; i++) {
                mid[i] = 0.5 * (L[i] + R[i]);
                side[i] = 0.5 * (L[i] - R[i]);
            }
            this.midSamples = mid;
            this.sideSamples = side;
        } else {
            this.midSamples = rendered.getChannelData(0);
            this.sideSamples = null;
        }

        // Precompute waveform peaks (240 buckets)
        const buckets = 240;
        const peaks = new Float32Array(buckets);
        const step = Math.max(1, Math.floor(this.midSamples.length / buckets));
        let maxPeak = 1e-5;
        for (let b = 0; b < buckets; b++) {
            const s0 = b * step;
            const s1 = Math.min(this.midSamples.length, s0 + step);
            let p = 0;
            for (let i = s0; i < s1; i++) {
                const a = Math.abs(this.midSamples[i]);
                if (a > p) p = a;
            }
            peaks[b] = p;
            if (p > maxPeak) maxPeak = p;
        }
        for (let b = 0; b < buckets; b++) peaks[b] /= maxPeak;
        this.waveformPeaks = peaks;

        this.settings.startSec = 0;
        this.settings.endSec = Math.min(this.duration, this.duration > 45 ? 30 : this.duration);

        this.extractPitch();
        this.buildSequence();
        return {
            fileName: this.fileName,
            duration: this.duration,
            startSec: this.settings.startSec,
            endSec: this.settings.endSec
        };
    }

    /**
     * Spectral Harmonic Salience + Viterbi Melody Tracking
     * Much more resilient than time-domain YIN on full polyphonic MP3 mixes.
     */
    extractPitch() {
        if (!this.midSamples) return;
        const sr = PrinterAudioEngine.SAMPLE_RATE;
        const N = PrinterAudioEngine.FFT_SIZE;
        const halfN = N >> 1;
        const hop = Math.round(this.frameStep * sr);
        const bandCfg = PrinterAudioEngine.BANDS[this.settings.band] || PrinterAudioEngine.BANDS.melody;
        const useCenter = Boolean(this.settings.centerFocus && this.sideSamples);

        const minMidi = bandCfg.minMidi;
        const maxMidi = bandCfg.maxMidi;
        const numNotes = maxMidi - minMidi + 1;
        const numStates = numNotes + 1; // index 0 = silence, 1..numNotes = MIDI notes

        // Precompute candidate note frequencies and harmonic bin positions
        const harmonics = [1, 2, 3, 4, 5];
        const hWeights = [1.0, 0.78, 0.56, 0.36, 0.22];
        const noteFreqs = new Float32Array(numNotes);
        const noteBins = [];
        for (let m = 0; m < numNotes; m++) {
            const midi = minMidi + m;
            const f0 = 440 * Math.pow(2, (midi - 69) / 12);
            noteFreqs[m] = f0;
            const bins = [];
            for (let h = 0; h < harmonics.length; h++) {
                const fh = f0 * harmonics[h];
                const bin = (fh * N) / sr;
                if (bin >= 1 && bin < halfN - 2) {
                    bins.push({ bin, w: hWeights[h] });
                }
            }
            noteBins.push(bins);
        }

        const mid = this.midSamples;
        const side = this.sideSamples;
        const hann = this._hann;
        const re = this._fftRe;
        const im = this._fftIm;
        const sre = this._sideRe;
        const sim = this._sideIm;
        const mag = new Float32Array(halfN);

        const totalFrames = Math.max(0, Math.floor((mid.length - N) / hop) + 1);
        if (totalFrames === 0) {
            this.rawFrames = [];
            return;
        }

        const frameTimes = new Float32Array(totalFrames);
        const frameRms = new Float32Array(totalFrames);
        const frameBestStrength = new Float32Array(totalFrames);
        // Flat salience matrix: totalFrames * numNotes
        const salienceAll = new Float32Array(totalFrames * numNotes);
        let globalPeakSalience = 1e-6;

        const minBinBand = Math.max(1, Math.floor((bandCfg.minHz * N) / sr));
        const maxBinBand = Math.min(halfN - 2, Math.ceil((bandCfg.maxHz * 4 * N) / sr));

        for (let fi = 0; fi < totalFrames; fi++) {
            const pos = fi * hop;
            frameTimes[fi] = pos / sr;

            let sq = 0;
            for (let i = 0; i < N; i++) {
                const v = mid[pos + i];
                sq += v * v;
                re[i] = v * hann[i];
                im[i] = 0;
            }
            frameRms[fi] = Math.sqrt(sq / N);
            this._fft(re, im);

            if (useCenter) {
                for (let i = 0; i < N; i++) {
                    sre[i] = side[pos + i] * hann[i];
                    sim[i] = 0;
                }
                this._fft(sre, sim);
                for (let b = 0; b < halfN; b++) {
                    const mm = Math.hypot(re[b], im[b]);
                    const sm = Math.hypot(sre[b], sim[b]);
                    // Attenuate wide stereo accompaniment to bring out center vocal/lead
                    const c = Math.max(0, mm - 0.75 * sm);
                    mag[b] = Math.log1p(c * 4.0);
                }
            } else {
                for (let b = 0; b < halfN; b++) {
                    mag[b] = Math.log1p(Math.hypot(re[b], im[b]) * 4.0);
                }
            }

            // Local spectral floor subtraction (suppresses broadband drum/noise energy)
            let bandSum = 0;
            let bandCnt = 0;
            for (let b = minBinBand; b <= maxBinBand; b++) {
                bandSum += mag[b];
                bandCnt++;
            }
            const noiseFloor = bandCnt > 0 ? (bandSum / bandCnt) * 1.15 : 0;

            const rowOff = fi * numNotes;
            let bestVal = 0;
            for (let m = 0; m < numNotes; m++) {
                const bins = noteBins[m];
                let score = 0;
                let wSum = 0;
                for (let k = 0; k < bins.length; k++) {
                    const bf = bins[k].bin;
                    const bi = Math.round(bf);
                    // Local peak around the harmonic bin (±1 bin handles slight tuning/vibrato)
                    const peak = Math.max(mag[bi - 1], mag[bi], mag[bi + 1]);
                    const excess = Math.max(0, peak - noiseFloor);
                    score += bins[k].w * excess;
                    wSum += bins[k].w;
                }
                if (wSum > 0) score /= wSum;
                // Slight penalty for sub-harmonics whose fundamental itself is weak
                const f0Bin = Math.round(bins[0].bin);
                const f0Peak = Math.max(mag[f0Bin - 1], mag[f0Bin], mag[f0Bin + 1]);
                if (f0Peak <= noiseFloor * 0.9) score *= 0.45;

                salienceAll[rowOff + m] = score;
                if (score > bestVal) bestVal = score;
            }
            frameBestStrength[fi] = bestVal;
            if (bestVal > globalPeakSalience) globalPeakSalience = bestVal;
        }

        this.peakStrength = globalPeakSalience;

        // Viterbi dynamic programming to trace ONE smooth, coherent melody line
        const backptr = new Int16Array(totalFrames * numStates);
        let prevDp = new Float32Array(numStates);
        let curDp = new Float32Array(numStates);

        const silenceBase = globalPeakSalience * 0.14;
        const stepPenalty = globalPeakSalience * 0.022;
        const octaveExtra = globalPeakSalience * 0.14;
        const voiceSwitchCost = globalPeakSalience * 0.08;

        // Frame 0 initialization
        prevDp[0] = silenceBase;
        for (let m = 0; m < numNotes; m++) {
            prevDp[m + 1] = salienceAll[m];
        }

        for (let fi = 1; fi < totalFrames; fi++) {
            const rowOff = fi * numNotes;
            const bpOff = fi * numStates;

            // State 0: silence
            {
                let bestScore = prevDp[0] + silenceBase;
                let bestPrev = 0;
                for (let pm = 1; pm < numStates; pm++) {
                    const sc = prevDp[pm] + silenceBase - voiceSwitchCost;
                    if (sc > bestScore) {
                        bestScore = sc;
                        bestPrev = pm;
                    }
                }
                curDp[0] = bestScore;
                backptr[bpOff] = bestPrev;
            }

            // Voiced states 1..numNotes
            for (let m = 0; m < numNotes; m++) {
                const st = m + 1;
                const emit = salienceAll[rowOff + m];

                // Transition from silence
                let bestScore = prevDp[0] + emit - voiceSwitchCost;
                let bestPrev = 0;

                // Transition from previous voiced states
                for (let pm = 0; pm < numNotes; pm++) {
                    const diff = Math.abs(m - pm);
                    let trans = -Math.min(diff, 14) * stepPenalty;
                    if (diff === 12 || diff === 24) trans -= octaveExtra;
                    const sc = prevDp[pm + 1] + emit + trans;
                    if (sc > bestScore) {
                        bestScore = sc;
                        bestPrev = pm + 1;
                    }
                }
                curDp[st] = bestScore;
                backptr[bpOff + st] = bestPrev;
            }

            // Normalize DP array to prevent float overflow on long songs
            let maxDp = curDp[0];
            for (let st = 1; st < numStates; st++) {
                if (curDp[st] > maxDp) maxDp = curDp[st];
            }
            for (let st = 0; st < numStates; st++) {
                prevDp[st] = curDp[st] - maxDp;
            }
        }

        // Backtrack optimal state sequence
        let bestLast = 0;
        for (let st = 1; st < numStates; st++) {
            if (prevDp[st] > prevDp[bestLast]) bestLast = st;
        }
        const path = new Int16Array(totalFrames);
        path[totalFrames - 1] = bestLast;
        for (let fi = totalFrames - 1; fi > 0; fi--) {
            path[fi - 1] = backptr[fi * numStates + path[fi]];
        }

        const frames = new Array(totalFrames);
        for (let fi = 0; fi < totalFrames; fi++) {
            const st = path[fi];
            if (st === 0) {
                frames[fi] = { time: frameTimes[fi], midi: 0, freq: 0, strength: 0, rms: frameRms[fi] };
            } else {
                const m = st - 1;
                const midi = minMidi + m;
                const strength = salienceAll[fi * numNotes + m];
                frames[fi] = {
                    time: frameTimes[fi],
                    midi,
                    freq: noteFreqs[m],
                    strength,
                    rms: frameRms[fi]
                };
            }
        }
        this.rawFrames = frames;
    }

    buildSequence() {
        if (!this.rawFrames.length) {
            this.notes = [];
            return [];
        }
        const s = this.settings;
        const startSec = Math.max(0, Math.min(this.duration, s.startSec));
        const endSec = Math.max(startSec + 0.1, Math.min(this.duration, s.endSec));
        const gate = this.peakStrength * (s.sensitivity / 100);

        const slice = this.rawFrames.filter(f => f.time >= startSec && f.time < endSec);
        const voicedFreqs = slice.filter(f => f.strength >= gate && f.freq > 0).map(f => f.freq).sort((a, b) => a - b);

        // Center pitch around speed ≈ 20 (range 9..44 gives much better musical intonation than 5..12!)
        if (voicedFreqs.length > 0) {
            const p15 = voicedFreqs[Math.floor(voicedFreqs.length * 0.15)];
            const p85 = voicedFreqs[Math.floor(voicedFreqs.length * 0.85)];
            const fMid = Math.sqrt(Math.max(50, p15) * Math.max(50, p85));
            this.baseK = fMid * 20;
        } else {
            this.baseK = 440 * 20;
        }

        const transposeFactor = Math.pow(2, -s.transpose / 12);
        const K = this.baseK * transposeFactor;

        // Quantize each frame to motor speed (5..48) or 0 (silence)
        const quantized = slice.map(f => {
            if (f.strength < gate || f.freq <= 0) {
                return { start: f.time, end: f.time + this.frameStep, speed: 0, freq: 0, midi: 0 };
            }
            const spd = Math.max(5, Math.min(48, Math.round(K / f.freq)));
            return { start: f.time, end: f.time + this.frameStep, speed: spd, freq: K / spd, midi: f.midi };
        });

        const mergeRuns = (items) => {
            const out = [];
            for (const item of items) {
                const prev = out[out.length - 1];
                if (prev && prev.speed === item.speed) {
                    prev.end = item.end;
                } else {
                    out.push({ ...item });
                }
            }
            return out;
        };

        let merged = mergeRuns(quantized);

        const minNoteSec = Math.max(0, Math.min(0.6, (s.minNoteMs ?? 100) / 1000));
        if (minNoteSec > 0) {
            const minRestSec = minNoteSec * 0.6;
            // Pass 1: bridge tiny silence dips between voiced notes
            for (let i = 1; i < merged.length - 1; i++) {
                const cur = merged[i];
                if (cur.speed === 0 && (cur.end - cur.start) < minRestSec) {
                    const prev = merged[i - 1];
                    const next = merged[i + 1];
                    if (prev.speed > 0 && next.speed > 0) {
                        cur.speed = prev.speed;
                        cur.freq = prev.freq;
                        cur.midi = prev.midi;
                    }
                }
            }
            merged = mergeRuns(merged);

            // Pass 2: absorb notes shorter than minNoteSec into their stronger/longer neighbor
            for (let pass = 0; pass < 2; pass++) {
                for (let i = 0; i < merged.length; i++) {
                    const cur = merged[i];
                    if (cur.speed === 0 || (cur.end - cur.start) >= minNoteSec) continue;
                    const prev = merged[i - 1];
                    const next = merged[i + 1];
                    const prevDur = prev && prev.speed > 0 ? (prev.end - prev.start) : -1;
                    const nextDur = next && next.speed > 0 ? (next.end - next.start) : -1;
                    if (prevDur >= nextDur && prevDur > 0) {
                        cur.speed = prev.speed;
                        cur.freq = prev.freq;
                        cur.midi = prev.midi;
                    } else if (nextDur > 0) {
                        cur.speed = next.speed;
                        cur.freq = next.freq;
                        cur.midi = next.midi;
                    }
                }
                merged = mergeRuns(merged);
            }
        }

        const tempo = Math.max(0.5, Math.min(2.0, s.tempo || 1.0));
        this.notes = merged.map(n => {
            const dur = Math.max(0.025, (n.end - n.start) / tempo);
            if (n.speed === 0) {
                return { ...n, steps: 0, pauseMs: Math.round(dur * 1000) };
            }
            const steps = Math.max(6, Math.round(dur * (PrinterAudioEngine.STEP_BASE / n.speed)));
            return { ...n, steps, pauseMs: 0 };
        });

        return this.notes;
    }

    buildBatches(targetBatchSec = 0.9) {
        const tempo = Math.max(0.5, Math.min(2.0, this.settings.tempo || 1.0));
        const batches = [];
        let curEvents = [];
        let curDur = 0;
        let batchStart = this.notes.length ? this.notes[0].start : this.settings.startSec;

        for (const n of this.notes) {
            const realDur = (n.end - n.start) / tempo;
            const ev = n.speed === 0
                ? { pause_ms: n.pauseMs }
                : { speed: n.speed, steps: n.steps };
            curEvents.push(ev);
            curDur += realDur;
            if (curDur >= targetBatchSec) {
                batches.push({
                    events: curEvents,
                    startSec: batchStart,
                    endSec: n.end,
                    durationSec: curDur
                });
                curEvents = [];
                curDur = 0;
                batchStart = n.end;
            }
        }
        if (curEvents.length > 0) {
            batches.push({
                events: curEvents,
                startSec: batchStart,
                endSec: this.notes[this.notes.length - 1].end,
                durationSec: curDur
            });
        }
        return batches;
    }

    startPreview(onTick, onEnd) {
        this.stopPreview();
        if (!this.notes.length) return;
        const ctx = this._ensureContext();
        const tempo = Math.max(0.5, Math.min(2.0, this.settings.tempo || 1.0));
        const startOrigin = this.notes[0].start;
        const totalRealDur = (this.notes[this.notes.length - 1].end - startOrigin) / tempo;

        const osc = ctx.createOscillator();
        const filter = ctx.createBiquadFilter();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        filter.type = 'lowpass';
        filter.frequency.value = 1800;

        osc.connect(filter);
        filter.connect(gain);
        gain.connect(ctx.destination);

        const t0 = ctx.currentTime + 0.04;
        gain.gain.setValueAtTime(0, t0);

        // Map motor speed (5..48) to audible preview pitch (~140..1300 Hz)
        const previewK = 7000;
        for (const n of this.notes) {
            const nt0 = t0 + (n.start - startOrigin) / tempo;
            const nt1 = t0 + (n.end - startOrigin) / tempo;
            if (n.speed === 0) {
                gain.gain.setValueAtTime(0.0001, nt0);
            } else {
                const hz = Math.max(90, Math.min(1600, previewK / n.speed));
                osc.frequency.setValueAtTime(hz, nt0);
                gain.gain.setValueAtTime(0.11, nt0);
                gain.gain.setValueAtTime(0.0001, Math.max(nt0 + 0.005, nt1 - 0.004));
            }
        }
        gain.gain.setValueAtTime(0, t0 + totalRealDur + 0.02);

        osc.start(t0);
        osc.stop(t0 + totalRealDur + 0.05);

        this._previewPlaying = true;
        const cleanup = () => {
            if (!this._previewPlaying) return;
            this._previewPlaying = false;
            this.playheadSec = null;
            if (this._previewRaf) cancelAnimationFrame(this._previewRaf);
            this._previewRaf = null;
            try { osc.stop(); } catch (_) {}
            try { osc.disconnect(); filter.disconnect(); gain.disconnect(); } catch (_) {}
            this._previewStopFn = null;
            if (onEnd) onEnd();
        };
        this._previewStopFn = cleanup;
        osc.onended = cleanup;

        const tick = () => {
            if (!this._previewPlaying) return;
            const elapsed = Math.max(0, ctx.currentTime - t0);
            this.playheadSec = Math.min(this.settings.endSec, startOrigin + elapsed * tempo);
            if (onTick) onTick(this.playheadSec);
            if (elapsed < totalRealDur + 0.05) {
                this._previewRaf = requestAnimationFrame(tick);
            }
        };
        this._previewRaf = requestAnimationFrame(tick);
    }

    stopPreview() {
        if (this._previewStopFn) this._previewStopFn();
    }

    drawVisualization(canvas) {
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const w = canvas.width;
        const h = canvas.height;
        const style = getComputedStyle(document.body);
        const bg = style.getPropertyValue('--surface-2').trim() || '#232328';
        const waveCol = style.getPropertyValue('--border-strong').trim() || '#555';
        const ink = style.getPropertyValue('--text').trim() || '#eee';
        const muted = style.getPropertyValue('--text-muted').trim() || '#888';

        ctx.clearRect(0, 0, w, h);
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        if (!this.duration || !this.waveformPeaks) {
            ctx.fillStyle = muted;
            ctx.font = '12px system-ui, sans-serif';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText('MP3 / WAV / OGG', w / 2, h / 2);
            return;
        }

        const startX = (this.settings.startSec / this.duration) * w;
        const endX = (this.settings.endSec / this.duration) * w;

        ctx.fillStyle = 'rgba(0, 0, 0, 0.14)';
        ctx.fillRect(0, 0, startX, h);
        ctx.fillRect(endX, 0, w - endX, h);

        const peaks = this.waveformPeaks;
        const barW = w / peaks.length;
        ctx.fillStyle = waveCol;
        for (let i = 0; i < peaks.length; i++) {
            const bh = Math.max(2, peaks[i] * (h - 14));
            ctx.fillRect(i * barW, (h - bh) / 2, Math.max(1, barW - 0.5), bh);
        }

        ctx.fillStyle = ink;
        for (const n of this.notes) {
            if (n.speed === 0) continue;
            const x0 = (n.start / this.duration) * w;
            const x1 = (n.end / this.duration) * w;
            const norm = 1 - (Math.log(n.speed) - Math.log(5)) / (Math.log(48) - Math.log(5));
            const y = 6 + (1 - Math.max(0, Math.min(1, norm))) * (h - 14);
            ctx.fillRect(x0, y, Math.max(2, x1 - x0), 3);
        }

        ctx.fillStyle = ink;
        ctx.fillRect(Math.max(0, startX - 1), 0, 2, h);
        ctx.fillRect(Math.min(w - 2, endX - 1), 0, 2, h);

        if (this.playheadSec !== null && this.playheadSec >= 0) {
            const px = (this.playheadSec / this.duration) * w;
            ctx.fillStyle = '#ef4444';
            ctx.fillRect(px - 1, 0, 2, h);
        }
    }
}
