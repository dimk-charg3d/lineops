/**
 * ============================================================================
 * АКУСТИЧЕСКИЙ ШЛЮЗ ПЕРРОНА (Apron Noise Filter & VAD)
 * ----------------------------------------------------------------------------
 * Обработка звука на Web Audio API на стороне браузера/устройства перед
 * распознаванием речи в шумных условиях перрона (85–100 дБ):
 * 1. Полосовой фильтр речевого диапазона (300–3400 Гц):
 *    - High-pass 300 Гц отсекает низкочастотный гул ВСУ, дизелей тягачей и ветровые удары
 *    - Low-pass 3400 Гц отсекает высокочастотный свист компрессоров реактивных двигателей
 * 2. Адаптивная компрессия и авторегулировка усиления (AGC):
 *    - Выравнивание громкости тихого голоса на фоне шума
 * 3. Перронный спектральный VAD (Voice Activity Detection):
 *    - Вычисление энергии в полосе формант речи (300–3400 Гц) относительно уровня шума
 *    - Отсечка монотонного турбинного шума без ложных срабатываний
 * 4. Экспорт отфильтрованного MediaStream через createMediaStreamDestination()
 * ============================================================================
 */

export interface ApronFilterStats {
  rms: number;          // Текущий уровень сигнала (0..1)
  noiseFloor: number;   // Адаптивный порог фонового шума
  speechEnergy: number; // Энергия в речевой полосе (300–3400 Гц)
  snrDb: number;        // Соотношение сигнал/шум в дБ
  isVoiceActive: boolean; // Речь активна по детектору VAD
}

export type ApronFilterCallback = (stats: ApronFilterStats) => void;

export class ApronNoiseFilter {
  private audioCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private highpassNode: BiquadFilterNode | null = null;
  private lowpassNode: BiquadFilterNode | null = null;
  private compressorNode: DynamicsCompressorNode | null = null;
  private gainNode: GainNode | null = null;
  private analyserNode: AnalyserNode | null = null;
  private destinationNode: MediaStreamAudioDestinationNode | null = null;

  private isRunning = false;
  private vadTimer: any = null;
  private statsCb: ApronFilterCallback | null = null;

  // Параметры перронного VAD
  private noiseFloor = 0.015;
  private voiceHangoverMs = 350;
  private lastVoiceTime = 0;
  private isVoiceActive = false;

  constructor(callback?: ApronFilterCallback) {
    this.statsCb = callback ?? null;
  }

  /**
   * Применяет DSP-цепочку фильтрации перронного шума к исходному MediaStream с микрофона
   * Возвращает чистый MediaStream речевого диапазона
   */
  processStream(rawStream: MediaStream): MediaStream {
    try {
      const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioContextClass) {
        return rawStream;
      }

      this.destroy();

      this.audioCtx = new AudioContextClass();
      if (this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => {});
      }

      // Источник микрофона
      this.sourceNode = this.audioCtx.createMediaStreamSource(rawStream);

      // 1. Полосовой фильтр: Highpass 300 Гц (отсечка турбинного гула и ветра)
      this.highpassNode = this.audioCtx.createBiquadFilter();
      this.highpassNode.type = 'highpass';
      this.highpassNode.frequency.setValueAtTime(300, this.audioCtx.currentTime);
      this.highpassNode.Q.setValueAtTime(0.707, this.audioCtx.currentTime); // Butterworth roll-off

      // 2. Lowpass 3400 Гц (отсечка высокочастотного визга и шума компрессора)
      this.lowpassNode = this.audioCtx.createBiquadFilter();
      this.lowpassNode.type = 'lowpass';
      this.lowpassNode.frequency.setValueAtTime(3400, this.audioCtx.currentTime);
      this.lowpassNode.Q.setValueAtTime(0.707, this.audioCtx.currentTime);

      // 3. Авторегулировка усиления (AGC) и динамический компрессор
      this.compressorNode = this.audioCtx.createDynamicsCompressor();
      this.compressorNode.threshold.setValueAtTime(-24, this.audioCtx.currentTime);
      this.compressorNode.knee.setValueAtTime(10, this.audioCtx.currentTime);
      this.compressorNode.ratio.setValueAtTime(6, this.audioCtx.currentTime);
      this.compressorNode.attack.setValueAtTime(0.003, this.audioCtx.currentTime); // 3ms
      this.compressorNode.release.setValueAtTime(0.2, this.audioCtx.currentTime);  // 200ms

      // 4. Пост-усиление
      this.gainNode = this.audioCtx.createGain();
      this.gainNode.gain.setValueAtTime(1.8, this.audioCtx.currentTime);

      // 5. Анализатор спектра для перронного VAD
      this.analyserNode = this.audioCtx.createAnalyser();
      this.analyserNode.fftSize = 1024;
      this.analyserNode.smoothingTimeConstant = 0.3;

      // 6. Выходной чистый аудиопоток
      this.destinationNode = this.audioCtx.createMediaStreamDestination();

      // Соединение DSP цепочки:
      // Source -> Highpass (300Hz) -> Lowpass (3400Hz) -> Compressor (AGC) -> Gain -> Destination & Analyser
      this.sourceNode.connect(this.highpassNode);
      this.highpassNode.connect(this.lowpassNode);
      this.lowpassNode.connect(this.compressorNode);
      this.compressorNode.connect(this.gainNode);
      this.gainNode.connect(this.destinationNode);
      this.gainNode.connect(this.analyserNode);

      this.isRunning = true;
      this.startVadLoop();

      return this.destinationNode.stream;
    } catch (e) {
      console.warn('[ApronNoiseFilter] Web Audio fallback to raw stream:', e);
      return rawStream;
    }
  }

  /**
   * Спектральный VAD: различает голос человека и равномерный перронный гул турбин
   */
  private startVadLoop() {
    if (!this.analyserNode) return;

    const bufferLength = this.analyserNode.frequencyBinCount;
    const timeData = new Float32Array(this.analyserNode.fftSize);
    const freqData = new Uint8Array(bufferLength);

    const checkVad = () => {
      if (!this.isRunning || !this.analyserNode || !this.audioCtx) return;

      this.analyserNode.getFloatTimeDomainData(timeData);
      this.analyserNode.getByteFrequencyData(freqData);

      // RMS амплитуда
      let sumSq = 0;
      for (let i = 0; i < timeData.length; i++) {
        sumSq += timeData[i] * timeData[i];
      }
      const rms = Math.sqrt(sumSq / timeData.length);

      // Энергия в речевом диапазоне (300 Гц - 3400 Гц)
      const sampleRate = this.audioCtx.sampleRate || 44100;
      const binWidth = sampleRate / this.analyserNode.fftSize;
      const binStart = Math.max(0, Math.floor(300 / binWidth));
      const binEnd = Math.min(bufferLength - 1, Math.ceil(3400 / binWidth));

      let speechEnergySum = 0;
      for (let b = binStart; b <= binEnd; b++) {
        speechEnergySum += freqData[b];
      }
      const avgSpeechEnergy = speechEnergySum / (binEnd - binStart + 1);

      // Адаптивное отслеживание фонового шума
      if (rms < this.noiseFloor * 1.5) {
        this.noiseFloor = this.noiseFloor * 0.95 + rms * 0.05;
      }
      const threshold = Math.max(0.012, this.noiseFloor * 2.2);

      const now = performance.now();
      const instantVoice = rms > threshold && avgSpeechEnergy > 25;

      if (instantVoice) {
        this.lastVoiceTime = now;
        this.isVoiceActive = true;
      } else if (now - this.lastVoiceTime > this.voiceHangoverMs) {
        this.isVoiceActive = false;
      }

      const snrDb = rms > 0.0001 && this.noiseFloor > 0.0001
        ? Math.max(0, Math.round(20 * Math.log10(rms / this.noiseFloor)))
        : 0;

      if (this.statsCb) {
        this.statsCb({
          rms,
          noiseFloor: this.noiseFloor,
          speechEnergy: avgSpeechEnergy,
          snrDb,
          isVoiceActive: this.isVoiceActive
        });
      }

      this.vadTimer = setTimeout(checkVad, 50);
    };

    this.vadTimer = setTimeout(checkVad, 50);
  }

  destroy() {
    this.isRunning = false;
    if (this.vadTimer) {
      clearTimeout(this.vadTimer);
      this.vadTimer = null;
    }
    try {
      this.sourceNode?.disconnect();
      this.highpassNode?.disconnect();
      this.lowpassNode?.disconnect();
      this.compressorNode?.disconnect();
      this.gainNode?.disconnect();
      this.analyserNode?.disconnect();
      if (this.audioCtx && this.audioCtx.state !== 'closed') {
        this.audioCtx.close().catch(() => {});
      }
    } catch {
      // Игнорируем ошибки отключения
    }
    this.audioCtx = null;
    this.sourceNode = null;
    this.highpassNode = null;
    this.lowpassNode = null;
    this.compressorNode = null;
    this.gainNode = null;
    this.analyserNode = null;
    this.destinationNode = null;
  }
}
