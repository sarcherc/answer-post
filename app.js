(function () {
  "use strict";

  const answers = window.ANSWER_BOOK_DATA || [];
  if (!answers.length) {
    console.error("找不到答案郵筒資料 (ANSWER_BOOK_DATA)。");
    return;
  }

  // DOM 元素
  const postboxWrapper = document.getElementById("postboxWrapper");
  const mailRushLayer = document.getElementById("mailRushLayer");
  const letterCard = document.getElementById("letterCard");
  const openPostboxBtn = document.getElementById("openPostboxBtn");
  const resultActions = document.getElementById("resultActions");
  const askAgainBtn = document.getElementById("askAgainBtn");
  const downloadPostcardBtn = document.getElementById("downloadPostcardBtn");
  const copyBtn = document.getElementById("copyBtn");
  const pageNumberEl = document.getElementById("pageNumber");
  const answerQuoteEl = document.getElementById("answerQuote");
  const postmarkDateEl = document.getElementById("postmarkDate");
  const greetingTitleEl = document.getElementById("greetingTitle");
  const greetingSubtitleEl = document.getElementById("greetingSubtitle");
  const initialGreetingSubtitleHtml = greetingSubtitleEl.innerHTML;
  const soundToggleBtn = document.getElementById("soundToggle");
  const soundIconEl = document.getElementById("soundIcon");
  const soundLabelEl = document.getElementById("soundLabel");
  const toastEl = document.getElementById("toast");

  let isAnimating = false;
  let soundEnabled = true;
  let audioCtx = null;
  let currentAnswer = null;
  let toastTimer = null;
  let animTimeoutIds = [];

  /**
   * 以按下按鈕的 timestamp (ms) 作為 random seed 的 Mulberry32 PRNG
   * @param {number} timestampMs
   * @returns {() => number}
   */
  function createTimestampRng(timestampMs) {
    const low = timestampMs >>> 0;
    const high = Math.floor(timestampMs / 0x100000000) >>> 0;
    let seed = (low ^ Math.imul(high ^ 0x9e3779b9, 0x85ebca6b)) >>> 0;

    return function mulberry32() {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function ensureAudioContext() {
    if (!soundEnabled) return null;
    if (!audioCtx) {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (AudioContextClass) {
        audioCtx = new AudioContextClass();
      }
    }
    if (audioCtx && audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  /**
   * 郵筒門鎖開啟的清脆金屬聲
   */
  function playPostboxLatchSound() {
    const ctx = ensureAudioContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(320, now);
      osc.frequency.exponentialRampToValueAtTime(140, now + 0.08);
      gain.gain.setValueAtTime(0.06, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.11);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.12);
    } catch (_) {
      // 忽略音效播放錯誤
    }
  }

  /**
   * 信件與明信片飛出時的紙張呼嘯聲
   */
  function playPaperWhooshSound(volume = 0.055) {
    const ctx = ensureAudioContext();
    if (!ctx) return;

    try {
      const duration = 0.12;
      const bufferSize = Math.floor(ctx.sampleRate * duration);
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);

      for (let i = 0; i < bufferSize; i++) {
        const envelope = Math.sin((i / bufferSize) * Math.PI);
        data[i] = (Math.random() * 2 - 1) * envelope;
      }

      const source = ctx.createBufferSource();
      source.buffer = buffer;

      const filter = ctx.createBiquadFilter();
      filter.type = "bandpass";
      filter.frequency.value = 1100 + Math.random() * 700;
      filter.Q.value = 1.0;

      const gain = ctx.createGain();
      gain.gain.value = volume;

      source.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      source.start();
    } catch (_) {
      // 忽略音效播放錯誤
    }
  }

  /**
   * 信件抵達時的溫暖提示音
   */
  function playSettleChime() {
    const ctx = ensureAudioContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(528, now);
      osc.frequency.exponentialRampToValueAtTime(660, now + 0.35);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.045, now + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.65);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.7);
    } catch (_) {
      // 忽略音效播放錯誤
    }
  }

  function clearAnimTimers() {
    animTimeoutIds.forEach((id) => clearTimeout(id));
    animTimeoutIds = [];
  }

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove("show");
    }, 2200);
  }

  function formatLetterNumber(id) {
    return `第 ${String(id).padStart(3, "0")} 號信`;
  }

  function formatPageNumber(id) {
    return `第 ${String(id).padStart(3, "0")} 頁`;
  }

  function getTodayDateString() {
    const now = new Date();
    return `${now.getFullYear()}.${String(now.getMonth() + 1).padStart(2, "0")}.${String(
      now.getDate()
    ).padStart(2, "0")}`;
  }

  /**
   * 打開郵筒 -> 一堆信和明信片向使用者推進 -> 停在取出的那一封信
   */
  function openPostboxAndReceiveMail() {
    if (isAnimating) return;
    isAnimating = true;
    clearAnimTimers();

    // 以按下按鈕的時間戳記作為 random seed
    const pressTimestamp = Date.now();
    const rng = createTimestampRng(pressTimestamp);
    const chosenIndex = Math.floor(rng() * answers.length);
    const chosen = answers[chosenIndex];
    currentAnswer = chosen;

    // 預先填入結果信箋內容
    const todayStr = getTodayDateString();
    pageNumberEl.textContent = formatLetterNumber(chosen.id);
    answerQuoteEl.textContent = chosen.text;
    if (postmarkDateEl) {
      postmarkDateEl.textContent = todayStr;
    }

    // 切換按鈕與狀態
    openPostboxBtn.disabled = true;
    openPostboxBtn.querySelector(".btn-text").textContent = "打開郵筒中…";
    resultActions.classList.add("hidden");
    postboxWrapper.dataset.state = "receiving";
    letterCard.setAttribute("aria-hidden", "true");

    greetingTitleEl.textContent = "郵筒已開啟，信件正飛向你…";
    greetingSubtitleEl.textContent = "時間正在信堆中挑選屬於你此刻的回信。";

    playPostboxLatchSound();

    // 建立一堆向使用者推進的信件與明信片
    mailRushLayer.innerHTML = "";
    const mailCount = 14;
    const baseDelay = 320; // 等郵筒門打開
    let maxEnd = 0;

    for (let i = 0; i < mailCount; i++) {
      const el = document.createElement("div");
      const isPostcard = i % 2 === 1;
      el.className = `flying-mail ${isPostcard ? "is-postcard" : "is-envelope"}`;

      // 向四周擴散並朝鏡頭推進的軌跡
      const angle = ((i / mailCount) * Math.PI * 2) + (rng() - 0.5) * 0.5;
      const spreadX = Math.cos(angle) * (180 + rng() * 240);
      const spreadY = Math.sin(angle) * (110 + rng() * 160);
      const rot = (rng() - 0.5) * 56;
      const delay = baseDelay + i * 75;
      const duration = 760 + Math.round(rng() * 220);

      el.style.setProperty("--tx", `${Math.round(spreadX)}px`);
      el.style.setProperty("--ty", `${Math.round(spreadY)}px`);
      el.style.setProperty("--rot", `${rot.toFixed(1)}deg`);
      el.style.animationDelay = `${delay}ms`;
      el.style.animationDuration = `${duration}ms`;
      el.style.zIndex = String(i + 1);

      mailRushLayer.appendChild(el);

      if (i % 2 === 0) {
        const whooshId = setTimeout(() => {
          playPaperWhooshSound(0.04 + (i / mailCount) * 0.03);
        }, delay + 50);
        animTimeoutIds.push(whooshId);
      }

      maxEnd = Math.max(maxEnd, delay + duration);
    }

    // 最後一封屬於使用者的信，從郵筒飛向畫面中央停住
    const chosenEl = document.createElement("div");
    chosenEl.className = "flying-mail is-envelope is-chosen";
    const chosenDelay = baseDelay + mailCount * 68;
    const chosenDuration = 720;
    chosenEl.style.animationDelay = `${chosenDelay}ms`;
    chosenEl.style.animationDuration = `${chosenDuration}ms`;
    chosenEl.style.zIndex = String(mailCount + 5);
    mailRushLayer.appendChild(chosenEl);

    const chosenEnd = chosenDelay + chosenDuration;
    const settleId = setTimeout(() => {
      mailRushLayer.innerHTML = "";
      postboxWrapper.dataset.state = "open";
      letterCard.setAttribute("aria-hidden", "false");
      isAnimating = false;

      greetingTitleEl.textContent = "這封信，是時間寄給你的回答";
      greetingSubtitleEl.textContent = "細讀這句話，感受它與你心中問題的共鳴。";

      openPostboxBtn.classList.add("hidden");
      openPostboxBtn.disabled = false;
      openPostboxBtn.querySelector(".btn-text").textContent = "拿取你的信";
      resultActions.classList.remove("hidden");

      playSettleChime();
    }, Math.max(chosenEnd, maxEnd - 150));

    animTimeoutIds.push(settleId);
  }

  /**
   * 回到初始關閉郵筒狀態
   */
  function resetPostbox() {
    if (isAnimating) return;
    clearAnimTimers();
    mailRushLayer.innerHTML = "";
    postboxWrapper.dataset.state = "closed";
    letterCard.setAttribute("aria-hidden", "true");

    greetingTitleEl.textContent = "歡迎來到《答案郵筒》";
    greetingSubtitleEl.innerHTML = initialGreetingSubtitleHtml;

    resultActions.classList.add("hidden");
    openPostboxBtn.classList.remove("hidden");
    openPostboxBtn.disabled = false;
    openPostboxBtn.focus();
  }

  /**
   * 依最大寬度自動斷行（支援中英文混排）
   */
  function wrapTextLines(ctx, text, maxWidth) {
    const lines = [];
    let currentLine = "";

    for (const char of text) {
      const testLine = currentLine + char;
      if (ctx.measureText(testLine).width > maxWidth && currentLine.length > 0) {
        lines.push(currentLine);
        currentLine = char;
      } else {
        currentLine = testLine;
      }
    }
    if (currentLine) {
      lines.push(currentLine);
    }
    return lines;
  }

  /**
   * 繪製鋸齒邊緣的 3.65 HKD 郵票
   */
  function drawPostageStamp(ctx, x, y, w, h) {
    ctx.save();

    const toothRadius = 6;
    const step = 16;

    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.fillStyle = "#f2eadb";
    ctx.shadowColor = "rgba(38, 25, 18, 0.18)";
    ctx.shadowBlur = 14;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 5;
    ctx.fill();
    ctx.shadowColor = "transparent";

    ctx.fillStyle = "#f7f1e5";
    for (let px = x + step / 2; px < x + w; px += step) {
      ctx.beginPath();
      ctx.arc(px, y, toothRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(px, y + h, toothRadius, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let py = y + step / 2; py < y + h; py += step) {
      ctx.beginPath();
      ctx.arc(x, py, toothRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x + w, py, toothRadius, 0, Math.PI * 2);
      ctx.fill();
    }

    const pad = 12;
    const ix = x + pad;
    const iy = y + pad;
    const iw = w - pad * 2;
    const ih = h - pad * 2;

    const grad = ctx.createLinearGradient(ix, iy, ix + iw, iy + ih);
    grad.addColorStop(0, "#3b281e");
    grad.addColorStop(1, "#241711");
    ctx.fillStyle = grad;
    ctx.fillRect(ix, iy, iw, ih);

    ctx.strokeStyle = "rgba(200, 168, 107, 0.75)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(ix + 6, iy + 6, iw - 12, ih - 12);

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    ctx.fillStyle = "#c8a86b";
    ctx.font = '500 13px "Cormorant Garamond", Georgia, serif';
    ctx.fillText("A PIECE OF ANSWER", ix + iw / 2, iy + 26);

    ctx.fillStyle = "#e5cf9e";
    ctx.font = '400 20px "LXGW WenKai TC", "Noto Serif TC", serif';
    ctx.fillText("答案郵筒", ix + iw / 2, iy + 54);

    ctx.strokeStyle = "rgba(200, 168, 107, 0.5)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(ix + iw / 2, iy + 96, 20, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = "#e5cf9e";
    ctx.font = '400 18px "Noto Serif TC", serif';
    ctx.fillText("✦", ix + iw / 2, iy + 97);

    ctx.fillStyle = "#e5cf9e";
    ctx.font = '600 24px "Cormorant Garamond", Georgia, serif';
    ctx.fillText("3.65 HKD", ix + iw / 2, iy + ih - 30);

    ctx.restore();
  }

  /**
   * 繪製即日郵戳（含水波紋銷戳線與當日日期）
   */
  function drawPostmark(ctx, cx, cy, dateStr) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((-12 * Math.PI) / 180);

    const inkColor = "rgba(58, 50, 45, 0.72)";
    ctx.strokeStyle = inkColor;
    ctx.fillStyle = inkColor;

    for (let i = -1; i <= 1; i++) {
      const yOffset = i * 16;
      ctx.beginPath();
      ctx.lineWidth = 1.6;
      ctx.moveTo(-172, yOffset);
      ctx.bezierCurveTo(-144, yOffset - 8, -120, yOffset + 8, -94, yOffset);
      ctx.bezierCurveTo(-80, yOffset - 5, -68, yOffset + 5, -60, yOffset);
      ctx.stroke();
    }

    const outerR = 64;
    const innerR = 54;

    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(0, 0, outerR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.arc(0, 0, innerR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-innerR + 3, -15);
    ctx.lineTo(innerR - 3, -15);
    ctx.moveTo(-innerR + 3, 15);
    ctx.lineTo(innerR - 3, 15);
    ctx.stroke();

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    ctx.font = '400 16px "LXGW WenKai TC", "Noto Serif TC", serif';
    ctx.fillText("答案郵筒", 0, -33);

    ctx.font = '600 18px "Cormorant Garamond", Georgia, serif';
    ctx.fillText(dateStr, 0, 1);

    ctx.font = '500 11px "Cormorant Garamond", Georgia, serif';
    ctx.fillText("HONG KONG", 0, 33);

    ctx.restore();
  }

  /**
   * 產生與書本/信箋同風格的答案明信片 Canvas
   */
  async function createPostcardCanvas(answer) {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }

    const width = 1500;
    const height = 1000;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#261912";
    ctx.fillRect(0, 0, width, height);

    const cardMargin = 32;
    const cardX = cardMargin;
    const cardY = cardMargin;
    const cardW = width - cardMargin * 2;
    const cardH = height - cardMargin * 2;

    const paperGrad = ctx.createLinearGradient(cardX, cardY, cardX + cardW, cardY + cardH);
    paperGrad.addColorStop(0, "#f9f4ea");
    paperGrad.addColorStop(0.5, "#f7f1e5");
    paperGrad.addColorStop(1, "#efe5d4");
    ctx.fillStyle = paperGrad;
    ctx.fillRect(cardX, cardY, cardW, cardH);

    const frameInset = 24;
    const fx = cardX + frameInset;
    const fy = cardY + frameInset;
    const fw = cardW - frameInset * 2;
    const fh = cardH - frameInset * 2;

    ctx.strokeStyle = "rgba(140, 109, 63, 0.36)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(fx, fy, fw, fh);

    ctx.strokeStyle = "rgba(200, 168, 107, 0.7)";
    ctx.lineWidth = 2;
    const cornerLen = 18;
    const cOff = 10;
    const corners = [
      [fx + cOff, fy + cOff, 1, 1],
      [fx + fw - cOff, fy + cOff, -1, 1],
      [fx + cOff, fy + fh - cOff, 1, -1],
      [fx + fw - cOff, fy + fh - cOff, -1, -1],
    ];
    for (const [cx, cy, dx, dy] of corners) {
      ctx.beginPath();
      ctx.moveTo(cx + dx * cornerLen, cy);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx, cy + dy * cornerLen);
      ctx.stroke();
    }

    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = "#8c6d3f";
    ctx.font = '500 18px "Cormorant Garamond", Georgia, serif';
    ctx.fillText("POSTCARD  ·  A PIECE OF ANSWER", fx + 46, fy + 44);

    ctx.fillStyle = "#3a322d";
    ctx.font = '400 34px "LXGW WenKai TC", "Noto Serif TC", serif';
    ctx.fillText("答案郵筒", fx + 46, fy + 76);

    ctx.fillStyle = "#7a6f66";
    ctx.font = '400 20px "LXGW WenKai TC", "Noto Serif TC", serif';
    ctx.fillText(formatPageNumber(answer.id), fx + 46, fy + 128);

    const stampW = 164;
    const stampH = 204;
    const stampX = fx + fw - stampW - 46;
    const stampY = fy + 42;
    drawPostageStamp(ctx, stampX, stampY, stampW, stampH);

    const dateStr = getTodayDateString();
    drawPostmark(ctx, stampX - 58, stampY + stampH - 16, dateStr);

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#3a322d";

    const quoteFontSize = answer.text.length > 18 ? 46 : 54;
    ctx.font = `400 ${quoteFontSize}px "LXGW WenKai TC", "Noto Serif TC", serif`;
    const lines = wrapTextLines(ctx, answer.text, fw - 220);
    const lineHeight = quoteFontSize * 1.65;
    const blockHeight = lines.length * lineHeight;
    const startY = fy + fh * 0.56 - blockHeight / 2 + lineHeight / 2;

    lines.forEach((line, idx) => {
      ctx.fillText(line, fx + fw / 2, startY + idx * lineHeight);
    });

    const dividerY = startY + (lines.length - 1) * lineHeight + lineHeight * 0.72;
    const divGrad = ctx.createLinearGradient(fx + fw / 2 - 70, 0, fx + fw / 2 + 70, 0);
    divGrad.addColorStop(0, "transparent");
    divGrad.addColorStop(0.5, "rgba(140, 109, 63, 0.65)");
    divGrad.addColorStop(1, "transparent");
    ctx.strokeStyle = divGrad;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(fx + fw / 2 - 70, dividerY);
    ctx.lineTo(fx + fw / 2 + 70, dividerY);
    ctx.stroke();

    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#7a6f66";
    ctx.font = '400 20px "LXGW WenKai TC", "Noto Serif TC", serif';
    ctx.fillText("願這一封信，剛好接住你此刻的問題。", fx + 46, fy + fh - 48);

    const sealSize = 38;
    const sealX = fx + fw - 46 - sealSize;
    const sealY = fy + fh - 48 - sealSize / 2;
    ctx.strokeStyle = "rgba(140, 109, 63, 0.65)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(sealX, sealY, sealSize, sealSize);

    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#8c6d3f";
    ctx.font = '400 20px "LXGW WenKai TC", "Noto Serif TC", serif';
    ctx.fillText("郵", sealX + sealSize / 2, sealY + sealSize / 2 + 1);

    return canvas;
  }

  /**
   * 下載答案明信片 PNG（純英文檔名）
   */
  async function downloadPostcard() {
    if (!currentAnswer) return;

    const btnTextEl = downloadPostcardBtn.querySelector(".btn-text");
    const originalText = btnTextEl.textContent;
    downloadPostcardBtn.disabled = true;
    btnTextEl.textContent = "生成明信片中…";

    try {
      const canvas = await createPostcardCanvas(currentAnswer);
      const dataUrl = canvas.toDataURL("image/png");
      const now = new Date();
      const yyyymmdd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(
        now.getDate()
      ).padStart(2, "0")}`;

      const link = document.createElement("a");
      link.download = `a-piece-of-answer-p${String(currentAnswer.id).padStart(3, "0")}-${yyyymmdd}.png`;
      link.href = dataUrl;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);

      showToast("已下載答案明信片");
    } catch (err) {
      console.error("生成明信片失敗：", err);
      showToast("明信片生成失敗，請稍後再試");
    } finally {
      downloadPostcardBtn.disabled = false;
      btnTextEl.textContent = originalText;
    }
  }

  /**
   * 複製當前解答到剪貼簿
   */
  async function copyCurrentAnswer() {
    if (!currentAnswer) return;
    const textToCopy = `《答案郵筒》${formatLetterNumber(currentAnswer.id)}：「${currentAnswer.text}」`;

    try {
      await navigator.clipboard.writeText(textToCopy);
      showToast("已複製這封解答");
    } catch (_) {
      const textarea = document.createElement("textarea");
      textarea.value = textToCopy;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
      showToast("已複製這封解答");
    }
  }

  function toggleSound() {
    soundEnabled = !soundEnabled;
    soundIconEl.textContent = soundEnabled ? "🔊" : "🔇";
    soundLabelEl.textContent = soundEnabled ? "音效開啟" : "音效靜音";
  }

  openPostboxBtn.addEventListener("click", openPostboxAndReceiveMail);
  askAgainBtn.addEventListener("click", resetPostbox);
  downloadPostcardBtn.addEventListener("click", downloadPostcard);
  copyBtn.addEventListener("click", copyCurrentAnswer);
  soundToggleBtn.addEventListener("click", toggleSound);
})();
