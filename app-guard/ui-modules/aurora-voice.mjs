// Aurora 副脑语音输入链路（MediaRecorder + 本地 Whisper ASR / 浏览器 Web Speech 兜底）

function initAuroraVoice() {
  const core = window.__sgCore;
  if (!core) return;
  const { api, fmtClock, showToast, panel, orbError, updateSend, deskEl } = core;

  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const hasMediaRec = Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  const home = deskEl('Mic');
  const desk = document.getElementById('aurora');
  if ((!SR && !hasMediaRec) || !home || !desk) return;
  home.hidden = false;
  const input = deskEl('Input');
  const hint = input.placeholder;
  let recorder;
  let stream;
  let speech;
  let audio;
  let meter;
  let samples;
  let recordingClock;
  let busy = false;
  let sessionSeq = 0;

  const reset = () => {
    sessionSeq += 1;
    if (recorder && recorder.state !== 'inactive') {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      try { recorder.stop(); } catch (err) { console.warn('[aurora-voice] recorder stop:', err); }
    }
    if (speech) {
      speech.onresult = null;
      speech.onerror = null;
      speech.onend = null;
      try { speech.abort(); } catch (err) { console.warn('[aurora-voice] speech abort:', err); }
    }
    stream?.getTracks().forEach((track) => track.stop());
    if (audio) void audio.close();
    stream = recorder = speech = audio = meter = null;
    busy = false;
    home.title = '语音输入';
    home.setAttribute('aria-pressed', 'false');
    input.readOnly = false;
    updateSend();
    clearInterval(recordingClock);
    const voiceTime = document.getElementById('voiceTime');
    if (voiceTime) voiceTime.hidden = true;
    input.placeholder = hint;
    desk.dataset.voice = '';
    desk.style.removeProperty('--voice-scale');
    if (typeof window.syncOrbState === 'function') window.syncOrbState();
  };

  function fail(message) {
    reset();
    orbError();
    showToast(message);
  }

  async function transcribe(blob) {
    const audioBase64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    const r = await api('/api/ai/transcribe', {
      method: 'POST',
      body: JSON.stringify({ audioBase64, mimeType: blob.type, filename: 'copilot.webm', language: 'zh' }),
    });
    if (!r.ok) throw Error(r.error || r.msg || '转写失败');
    return r.text;
  }

  function listen() {
    home.title = '再次点击结束录音';
    home.setAttribute('aria-pressed', 'true');
    desk.dataset.voice = 'listening';
    if (typeof window.syncOrbState === 'function') window.syncOrbState();
    updateSend();
    const clock = document.getElementById('voiceTime');
    if (clock) {
      clock.hidden = false;
      const started = Date.now();
      const tick = () => { clock.textContent = fmtClock((Date.now() - started) / 1000); };
      tick();
      recordingClock = setInterval(tick, 1000);
    }
    input.placeholder = '正在聆听 · 再点麦克风结束';
  }

  function levels() {
    if (!meter || desk.dataset.voice !== 'listening') return;
    meter.getByteTimeDomainData(samples);
    const peak = samples.reduce((max, v) => Math.max(max, Math.abs(v - 128)), 0);
    desk.style.setProperty('--voice-scale', String(1 + peak / 720));
    desk.style.setProperty('--voice-height', String(0.35 + peak / 90));
    requestAnimationFrame(levels);
  }

  function startBrowserSpeech() {
    if (!SR || busy) return;
    busy = true;
    const mySeq = sessionSeq;
    const draft = input.value;
    input.readOnly = true;
    const accept = (text) => {
      if (mySeq !== sessionSeq) return;
      input.value = draft + text;
      input.scrollLeft = input.scrollWidth;
    };
    try {
      speech = new SR();
      speech.lang = 'zh-CN';
      speech.interimResults = true;
      speech.onresult = (e) => accept(e.results[0][0].transcript);
      speech.onerror = (e) => { orbError(); showToast('语音识别失败 · ' + e.error); };
      speech.onend = () => { if (mySeq === sessionSeq) reset(); };
      speech.start();
      listen();
    } catch (err) { fail(err.message); }
  }

  async function voice() {
    if (busy) {
      if (recorder?.state === 'recording') recorder.stop();
      else if (speech) speech.stop();
      return;
    }
    if (!hasMediaRec) {
      startBrowserSpeech();
      return;
    }
    busy = true;
    const mySeq = sessionSeq;
    const draft = input.value;
    input.readOnly = true;
    function accept(text) {
      if (mySeq !== sessionSeq) return;
      input.value = draft + text;
      input.scrollLeft = input.scrollWidth;
    }
    if (hasMediaRec) {
      try {
        const nextStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (mySeq !== sessionSeq) {
          nextStream?.getTracks().forEach((track) => track.stop());
          return;
        }
        stream = nextStream;
        const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
        recorder = new MediaRecorder(stream, { mimeType });
        const chunks = [];
        let preview;
        recorder.ondataavailable = (ev) => {
          if (mySeq !== sessionSeq || !ev.data.size) return;
          chunks.push(ev.data);
          if (recorder.state === 'recording' && !preview && chunks.length <= 10) {
            preview = transcribe(new Blob(chunks, { type: mimeType })).then((text) => {
              if (mySeq === sessionSeq && text && recorder?.state === 'recording') accept(text);
            }, (err) => { home.title = '预览失败，结束后重试 · ' + err.message; })
              .finally(() => { preview = null; });
          }
        };
        recorder.onstop = async () => {
          if (mySeq !== sessionSeq) return;
          stream?.getTracks().forEach((track) => track.stop());
          clearInterval(recordingClock);
          desk.dataset.voice = 'thinking';
          if (typeof window.syncOrbState === 'function') window.syncOrbState();
          home.title = input.placeholder = '正在转写…';
          try {
            await preview;
            if (mySeq !== sessionSeq) return;
            const text = await transcribe(new Blob(chunks, { type: mimeType }));
            if (mySeq !== sessionSeq) return;
            if (!text) throw Error('未识别到语音');
            accept(text);
            reset();
          } catch (err) {
            if (mySeq === sessionSeq) fail(err.message);
          }
        };
        if (window.AudioContext && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
          audio = new window.AudioContext();
          meter = audio.createAnalyser();
          meter.fftSize = 256;
          samples = new Uint8Array(meter.fftSize);
          audio.createMediaStreamSource(stream).connect(meter);
        }
        recorder.start(4000);
        listen();
        levels();
        return;
      } catch (err) {
        if (mySeq !== sessionSeq) return;
        console.warn('[aurora-voice] MediaRecorder:', err);
        reset();
        if (!SR) return fail(err.message);
        panel('本地录音不可用', [
          `本机麦克风录音失败：${err.message || '未知错误'}`,
          '是否改用浏览器内置语音识别（可能将音频发送至浏览器云端服务）？',
        ], {
          改用浏览器语音识别: () => startBrowserSpeech(),
        });
        return;
      }
    }
    startBrowserSpeech();
  }

  let acknowledged = false;
  home.onclick = () => {
    if (busy || acknowledged) return voice();
    panel('语音输入', [
      hasMediaRec ? '录音将发往已配置的语音服务。前 40 秒分段预览，结束后完整转写。' : '将使用浏览器语音服务，可能联网。',
      '再次点击麦克风结束。文字会添加到草稿，确认后再发送。',
    ], {
      开始录音: () => { acknowledged = true; voice(); },
    });
  };

  window.addEventListener('pagehide', reset);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAuroraVoice, { once: true });
} else {
  initAuroraVoice();
}
