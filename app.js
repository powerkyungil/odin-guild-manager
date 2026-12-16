document.addEventListener('DOMContentLoaded', () => {
  const sidebar = document.getElementById('sidebar');
  const sidebarToggle = document.getElementById('sidebar-toggle');
  const sidebarClose = document.getElementById('sidebar-close');
  const layout = document.querySelector('.layout');
  const mainContent = document.querySelector('.main-content');
  const formContainer = document.getElementById('form-container');
  const applyAllBtn = document.getElementById('apply-all-btn');
  const scheduleContainer = document.getElementById('schedule-container');
  const statsContainer = document.getElementById('stats-container');
  const currentTimeDisplay = document.getElementById('current-time-display');
  const renderFilterCheckboxes = Array.from(document.querySelectorAll('.render-filter-chk'));
  const directInputTab = document.getElementById('direct-input-tab');
  const screenshotInputTab = document.getElementById('screenshot-input-tab');
  const directInputPanel = document.getElementById('direct-input-panel');
  const screenshotPanel = document.getElementById('screenshot-input-panel');
  const screenshotFileInput = document.getElementById('screenshot-file-input');
  const screenshotDropzone = document.getElementById('screenshot-dropzone');
  const screenshotPreview = document.getElementById('screenshot-preview');
  const screenshotPreviewImage = document.getElementById('screenshot-preview-image');
  const screenshotFileName = document.getElementById('screenshot-file-name');
  const screenshotImageSize = document.getElementById('screenshot-image-size');
  const screenshotStatus = document.getElementById('screenshot-status');
  const screenshotRemoveBtn = document.getElementById('screenshot-remove-btn');
  const screenshotAnalyzeBtn = document.getElementById('screenshot-analyze-btn');
  const ocrTemplateSelect = document.getElementById('ocr-template-select');
  const ocrResultPanel = document.getElementById('ocr-result-panel');
  const ocrResultList = document.getElementById('ocr-result-list');

  const currentSession = window.odinGetSession();
  const token = currentSession.token;
  const myRole = currentSession.role;
  const myNickname = currentSession.nickname || '회원';
  const isDeputyAccount = currentSession.isDeputy;
  const canManageSchedule = myRole === 'MASTER' || myRole === 'ADMIN';
  const getActionCharacter = () => window.odinGetActionCharacter?.() || null;
  const getActionCharacterKey = () => getActionCharacter()?.characterKey || null;
  const getActionCharacterName = () => getActionCharacter()?.characterName || myNickname;

  const handleAuthError = () => window.odinHandleAuthError();

  if (!token) return handleAuthError();

  if (isDeputyAccount) {
    layout?.classList.add('deputy-mode');
    mainContent?.classList.add('deputy-mode');
    if (document.getElementById('sidebar')) document.getElementById('sidebar').hidden = true;
    if (document.getElementById('sidebar-toggle')) document.getElementById('sidebar-toggle').hidden = true;
  }

  // --- Input mode / screenshot preparation ---
  // OCR credentials remain server-side. This step only normalizes the selected image
  // in the browser so the Micro server only needs to relay a small multipart file.
  const INPUT_MODE_STORAGE_KEY = 'odin_boss_input_mode';
  const OCR_RECOMMENDED_LONG_SIDE = 1960;
  const MAX_SCREENSHOT_FILE_SIZE = 20 * 1024 * 1024;
  let optimizedScreenshotFile = null;
  let screenshotPreviewUrl = null;
  let screenshotProcessVersion = 0;

  const formatFileSize = (bytes) => {
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))}KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  };

  const loadOcrTemplates = async () => {
    try {
      const response = await fetch('/api/v1/ocr/templates', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (response.status === 401) return handleAuthError();
      const data = await response.json();
      const templates = Array.isArray(data.templates) ? data.templates : [];
      ocrTemplateSelect.replaceChildren();
      if (templates.length === 0) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = '사용 가능한 템플릿이 없습니다';
        ocrTemplateSelect.appendChild(option);
        return;
      }

      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = '선택해주세요.';
      placeholder.disabled = true;
      placeholder.selected = true;
      ocrTemplateSelect.appendChild(placeholder);
      templates.forEach(template => {
        const option = document.createElement('option');
        option.value = String(template.id);
        option.textContent = template.name;
        ocrTemplateSelect.appendChild(option);
      });
      ocrTemplateSelect.disabled = false;
      screenshotAnalyzeBtn.disabled = true;
    } catch (error) {
      console.error('Failed to load OCR templates', error);
      ocrTemplateSelect.replaceChildren();
      const option = document.createElement('option');
      option.value = '';
      option.textContent = '템플릿 목록을 불러오지 못했습니다';
      ocrTemplateSelect.appendChild(option);
    }
  };

  const setInputMode = (mode) => {
    if (mode === 'screenshot' && myRole !== 'MASTER') mode = 'direct';
    const isScreenshot = mode === 'screenshot';
    directInputTab.classList.toggle('active', !isScreenshot);
    screenshotInputTab.classList.toggle('active', isScreenshot);
    directInputTab.setAttribute('aria-selected', String(!isScreenshot));
    screenshotInputTab.setAttribute('aria-selected', String(isScreenshot));
    directInputPanel.hidden = isScreenshot;
    screenshotPanel.hidden = !isScreenshot;
    localStorage.setItem(INPUT_MODE_STORAGE_KEY, mode);
  };

  const clearScreenshot = () => {
    screenshotProcessVersion += 1;
    optimizedScreenshotFile = null;
    screenshotFileInput.value = '';
    screenshotPreview.hidden = true;
    screenshotAnalyzeBtn.disabled = true;
    ocrResultPanel.hidden = true;
    ocrResultList.replaceChildren();
    screenshotStatus.textContent = '이미지는 이 기기에서 OCR 권장 크기로 최적화됩니다.';
    if (screenshotPreviewUrl) URL.revokeObjectURL(screenshotPreviewUrl);
    screenshotPreviewUrl = null;
    screenshotPreviewImage.removeAttribute('src');
  };

  const loadImage = (file) => new Promise((resolve, reject) => {
    const image = new Image();
    const sourceUrl = URL.createObjectURL(file);
    image.onload = () => {
      URL.revokeObjectURL(sourceUrl);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(sourceUrl);
      reject(new Error('이미지를 읽을 수 없습니다.'));
    };
    image.src = sourceUrl;
  });

  const prepareScreenshot = async (file) => {
    if (!file || !file.type.startsWith('image/')) return;
    if (file.size > MAX_SCREENSHOT_FILE_SIZE) {
      clearScreenshot();
      screenshotStatus.textContent = '20MB 이하의 PNG, JPG, WEBP 이미지를 선택해주세요.';
      return;
    }

    const version = ++screenshotProcessVersion;
    optimizedScreenshotFile = null;
    screenshotPreview.hidden = true;
    screenshotAnalyzeBtn.disabled = true;
    ocrResultPanel.hidden = true;
    ocrResultList.replaceChildren();
    screenshotStatus.textContent = '스크린샷을 OCR용 크기로 최적화하는 중…';

    try {
      const image = await loadImage(file);
      const scale = Math.min(1, OCR_RECOMMENDED_LONG_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
      const width = Math.max(1, Math.round(image.naturalWidth * scale));
      const height = Math.max(1, Math.round(image.naturalHeight * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d', { alpha: false });
      context.drawImage(image, 0, 0, width, height);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));

      if (version !== screenshotProcessVersion) return;
      if (!blob) throw new Error('이미지 최적화에 실패했습니다.');

      optimizedScreenshotFile = new File([blob], `${file.name.replace(/\.[^.]+$/, '') || 'boss-schedule'}-ocr.jpg`, { type: 'image/jpeg' });
      if (screenshotPreviewUrl) URL.revokeObjectURL(screenshotPreviewUrl);
      screenshotPreviewUrl = URL.createObjectURL(optimizedScreenshotFile);
      screenshotPreviewImage.src = screenshotPreviewUrl;
      screenshotFileName.textContent = file.name;
      screenshotImageSize.textContent = `${image.naturalWidth}×${image.naturalHeight} → ${width}×${height} · ${formatFileSize(optimizedScreenshotFile.size)}`;
      screenshotPreview.hidden = false;
      screenshotAnalyzeBtn.disabled = !ocrTemplateSelect.value;
      screenshotStatus.textContent = '최적화 완료. OCR 분석을 시작할 수 있습니다.';
      if (!ocrTemplateSelect.value) screenshotStatus.textContent = '스크린샷 템플릿을 선택해주세요.';
    } catch (error) {
      if (version !== screenshotProcessVersion) return;
      clearScreenshot();
      screenshotStatus.textContent = error.message || '이미지 처리 중 오류가 발생했습니다.';
    }
  };

  const parseOcrRemainingTime = (text) => {
    const unitToMs = { '일': 86400000, '시간': 3600000, '분': 60000, '초': 1000 };
    const matches = [...String(text || '').matchAll(/(\d+)\s*(일|시간|분|초)/g)];
    if (matches.length === 0) return null;

    const durationMs = matches.reduce((total, [, amount, unit]) => total + Number(amount) * unitToMs[unit], 0);
    return durationMs > 0 ? durationMs : null;
  };

  // The dungeon UI uses descriptive names while the schedule list keeps its
  // floor-prefixed canonical names. Keep these aliases local to OCR matching.
  const OCR_BOSS_ALIASES = {
    '4층분노의모네가름': ['분노의 모네가름'],
    '7층나태의드라우그': ['나태의 드라우그'],
    '10층다인홀로크': ['기만의 기사 다인홀로크'],
    '최하층강글': ['광란의 사제 강글로티'],
    '최하층굴베': ['광란의 굴베이그', '광란의 마수 굴베이그'],
    '최하층스네르': ['광란의 상속자 스네르', '광란의 참수자 스네르']
  };

  const normalizeOcrText = (text) => String(text || '').replace(/[\s·ㆍ,./-]/g, '');

  const normalizeOcrTextWithSourceIndexes = (text) => {
    const rawText = String(text || '');
    let normalizedText = '';
    const sourceIndexes = [];
    for (let index = 0; index < rawText.length; index += 1) {
      if (/[\s·ㆍ,./-]/.test(rawText[index])) continue;
      normalizedText += rawText[index];
      sourceIndexes.push(index);
    }
    return { normalizedText, sourceIndexes, rawText };
  };

  const formatOcrRemainingTime = (durationMs) => {
    let seconds = Math.floor(durationMs / 1000);
    const days = Math.floor(seconds / 86400);
    seconds %= 86400;
    const hours = Math.floor(seconds / 3600);
    seconds %= 3600;
    const minutes = Math.floor(seconds / 60);
    seconds %= 60;
    return [
      days ? `${days}일` : '',
      hours ? `${hours}시간` : '',
      minutes ? `${minutes}분` : '',
      seconds ? `${seconds}초` : ''
    ].filter(Boolean).join(' ');
  };

  const getOcrCurrentTime = (fields) => {
    const timeField = fields.find(field => {
      const name = String(field.name || field.fieldName || '').toLowerCase();
      const value = String(field.inferText ?? field.value ?? '');
      return /current[_\s-]*time|현재\s*시간/.test(name) || /\b\d{1,2}:\d{2}(?::\d{2})?\b/.test(value);
    });
    if (!timeField) return null;

    const value = String(timeField.inferText ?? timeField.value ?? '');
    const match = value.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!match) return null;

    const [, hoursText, minutesText, secondsText = '0'] = match;
    const hours = Number(hoursText);
    const minutes = Number(minutesText);
    const seconds = Number(secondsText);
    if (hours > 23 || minutes > 59 || seconds > 59) return null;

    const referenceTime = getNow().getTime();
    const referenceDate = getSeoulDateParts(referenceTime);
    let gameTime = getSeoulTimestamp(referenceDate.year, referenceDate.month, referenceDate.day, hours, minutes, seconds);

    // A screenshot may be analyzed shortly after midnight. Use the game-time
    // date closest to the application's synchronized server time.
    const halfDayMs = 12 * 60 * 60 * 1000;
    if (gameTime - referenceTime > halfDayMs) gameTime -= 24 * 60 * 60 * 1000;
    if (referenceTime - gameTime > halfDayMs) gameTime += 24 * 60 * 60 * 1000;

    return {
      fieldName: timeField.name || timeField.fieldName || 'current_time',
      value: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`,
      timestamp: gameTime
    };
  };

  const getOcrScheduleCandidates = (fields) => {
    const bossNames = [...new Set(
      customBossesList
        .filter(definition => definition.type !== '고정')
        .map(definition => definition.boss)
    )];
    const bossMatchers = bossNames.flatMap(boss => [boss, ...(OCR_BOSS_ALIASES[boss] || [])]
      .map(alias => ({ boss, alias: normalizeOcrText(alias) })))
      .sort((a, b) => b.alias.length - a.alias.length);
    const currentTime = getOcrCurrentTime(fields);
    const analyzedAt = currentTime?.timestamp || getNow().getTime();

    const candidates = fields.flatMap((field, index) => {
      const text = String(field.inferText ?? field.value ?? '').replace(/\s+/g, ' ').trim();
      const { normalizedText, sourceIndexes, rawText } = normalizeOcrTextWithSourceIndexes(text);
      const matches = [];
      bossMatchers.forEach(matcher => {
        let startAt = normalizedText.indexOf(matcher.alias);
        while (startAt !== -1) {
          matches.push({ ...matcher, startAt, endAt: startAt + matcher.alias.length });
          startAt = normalizedText.indexOf(matcher.alias, startAt + matcher.alias.length);
        }
      });

      // Multiple card values can occasionally be returned in a single OCR
      // field. Keep the longest matcher at each overlapping position, then
      // use the text after each boss name as that boss's remaining-time range.
      matches.sort((a, b) => a.startAt - b.startAt || b.alias.length - a.alias.length);
      const nonOverlappingMatches = matches.reduce((result, match) => {
        const previous = result[result.length - 1];
        if (!previous || match.startAt >= previous.endAt) result.push(match);
        return result;
      }, []);

      return nonOverlappingMatches.map((match, matchIndex) => {
        const nextMatch = nonOverlappingMatches[matchIndex + 1];
        const sourceStart = sourceIndexes[match.endAt] ?? rawText.length;
        const sourceEnd = sourceIndexes[nextMatch?.startAt] ?? rawText.length;
        const timeText = rawText.slice(sourceStart, sourceEnd);
        const isAppearing = /출[연현]\s*중/.test(timeText);
        const remainingMs = isAppearing ? 0 : parseOcrRemainingTime(timeText);
        if (remainingMs === null) return null;

        return {
          fieldName: field.name || field.fieldName || `필드 ${index + 1}`,
          boss: match.boss,
          rawText: text,
          remainingMs,
          isAppearing,
          spawnTime: analyzedAt + remainingMs
        };
      }).filter(Boolean);
    });

    return { candidates, currentTime };
  };

  const renderOcrRegistration = (candidates, totalFieldCount, currentTime) => {
    const registration = document.createElement('div');
    registration.className = 'ocr-registration';

    const heading = document.createElement('strong');
    heading.textContent = `스케줄 등록 대상 ${candidates.length}건`;
    registration.appendChild(heading);

    const help = document.createElement('p');
    const hasTargetSelectableBoss = candidates.some(candidate => customBossesList.some(definition =>
      (definition.type === '본섭' || definition.type === '침공') && definition.boss === candidate.boss
    ));
    const timeBasis = currentTime
      ? `게임 현재 시간 ${currentTime.value}을 기준으로 계산합니다.`
      : '현재 앱 시간을 기준으로 계산합니다.';
    help.textContent = hasTargetSelectableBoss
      ? `${timeBasis} 던전 보스는 공통 · 던전으로 자동 등록됩니다. 지역 보스만 등록할 서버를 선택하세요.`
      : `${timeBasis} 던전 보스는 공통 · 던전으로 자동 등록됩니다. 매칭되지 않거나 비어 있는 필드는 제외됩니다.`;
    registration.appendChild(help);

    const candidateList = document.createElement('div');
    candidateList.className = 'ocr-registration-list';
    candidates.forEach(candidate => {
      const row = document.createElement('div');
      row.className = 'ocr-registration-item';
      const boss = document.createElement('strong');
      boss.textContent = candidate.boss;
      const remaining = document.createElement('span');
      remaining.textContent = candidate.isAppearing ? '현재 출현' : `${formatOcrRemainingTime(candidate.remainingMs)} 후`;
      row.append(boss, remaining);
      candidateList.appendChild(row);
    });
    registration.appendChild(candidateList);

    if (candidates.length === 0) {
      const warning = document.createElement('p');
      warning.className = 'ocr-registration-warning';
      warning.textContent = `${totalFieldCount}개 필드에서 등록 가능한 보스명과 남은 시간을 찾지 못했습니다.`;
      registration.appendChild(warning);
      return registration;
    }

    const controls = document.createElement('div');
    controls.className = 'ocr-registration-controls';
    const label = document.createElement('label');
    label.textContent = '등록 대상';
    const targetSelect = document.createElement('select');
    // Each invasion server is its own target (value "침공:<slot>") once there
    // are two or more; with one server the request omits invasionServer.
    const invasionTargetOptions = hasMultipleInvasionServers()
      ? invasionServers.map(server => [`${INVASION_TYPE}:${server.slot}`, server.name])
      : [[INVASION_TYPE, INVASION_TYPE]];
    const targetOptions = hasTargetSelectableBoss
      ? [['본섭', '본섭'], ...invasionTargetOptions]
      : [['본섭', '공통 · 던전 자동 등록']];
    targetOptions.forEach(([value, text]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = text;
      targetSelect.appendChild(option);
    });
    targetSelect.disabled = !hasTargetSelectableBoss;
    label.appendChild(targetSelect);

    const registerButton = document.createElement('button');
    registerButton.type = 'button';
    registerButton.className = 'secondary-btn ocr-register-btn';
    registerButton.textContent = '확인 후 스케줄 등록';
    controls.append(label, registerButton);
    registration.appendChild(controls);

    registerButton.addEventListener('click', async () => {
      const [targetType, targetSlotText] = targetSelect.value.split(':');
      const targetSlot = targetSlotText ? Number(targetSlotText) : null;
      const targetLabel = targetSelect.selectedOptions[0]?.textContent || targetType;
      const scheduleByBoss = new Map();
      candidates.forEach(candidate => {
        const definition = customBossesList.find(item => item.type === '공통' && item.boss === candidate.boss)
          || customBossesList.find(item => item.type === targetType && item.boss === candidate.boss);
        if (!definition) return;
        const invasionServer = definition.type === INVASION_TYPE && targetSlot ? targetSlot : null;
        scheduleByBoss.set(`${definition.type}/${definition.region}/${definition.boss}/${invasionServer ?? ''}`, {
          type: definition.type,
          region: definition.region,
          boss: definition.boss,
          ...(invasionServer ? { invasionServer } : {}),
          spawnTime: candidate.spawnTime
        });
      });
      const schedules = [...scheduleByBoss.values()];
      if (schedules.length === 0) {
        screenshotStatus.textContent = `${targetLabel} 목록에서 등록할 보스를 찾지 못했습니다.`;
        return;
      }

      const originalText = registerButton.textContent;
      registerButton.disabled = true;
      registerButton.textContent = '스케줄 등록 중…';
      const saved = await uploadSchedules(schedules);
      if (saved) {
        registerButton.textContent = '등록 완료';
        screenshotStatus.textContent = `${targetLabel} 보스 스케줄 ${schedules.length}건을 등록했습니다.`;
      } else {
        registerButton.disabled = false;
        registerButton.textContent = originalText;
      }
    });

    return registration;
  };

  directInputTab.addEventListener('click', () => setInputMode('direct'));
  screenshotInputTab.addEventListener('click', () => setInputMode('screenshot'));
  screenshotFileInput.addEventListener('change', (event) => prepareScreenshot(event.target.files[0]));
  screenshotRemoveBtn.addEventListener('click', () => screenshotFileInput.click());
  ocrTemplateSelect.addEventListener('change', () => {
    screenshotAnalyzeBtn.disabled = !optimizedScreenshotFile || !ocrTemplateSelect.value;
    if (optimizedScreenshotFile && ocrTemplateSelect.value) {
      screenshotStatus.textContent = '최적화 완료. OCR 분석을 시작할 수 있습니다.';
    }
  });
  screenshotAnalyzeBtn.addEventListener('click', async () => {
    if (!optimizedScreenshotFile) return;
    const selectedTemplateId = Number(ocrTemplateSelect.value);
    if (!Number.isInteger(selectedTemplateId) || selectedTemplateId <= 0) {
      screenshotStatus.textContent = '스크린샷 템플릿을 선택해주세요.';
      return;
    }
    const originalLabel = screenshotAnalyzeBtn.textContent;
    screenshotAnalyzeBtn.disabled = true;
    screenshotAnalyzeBtn.textContent = 'OCR 분석 중…';
    screenshotStatus.textContent = '네이버 CLOVA Template OCR로 시간표를 분석하는 중…';
    ocrResultPanel.hidden = true;
    ocrResultList.replaceChildren();

    try {
      const response = await fetch('/api/v1/ocr/boss-schedule', {
        method: 'POST',
        headers: {
          'Content-Type': optimizedScreenshotFile.type,
          'Authorization': `Bearer ${token}`,
          'X-OCR-TEMPLATE-ID': String(selectedTemplateId)
        },
        body: optimizedScreenshotFile
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'OCR 분석에 실패했습니다.');

      const fields = (data.images || []).flatMap(image => Array.isArray(image.fields) ? image.fields : []);
      if (fields.length === 0) {
        screenshotStatus.textContent = '인식된 필드가 없습니다. 템플릿의 인식 영역을 확인해주세요.';
        return;
      }

      const { candidates, currentTime } = getOcrScheduleCandidates(fields);
      fields.forEach((field, index) => {
        const item = document.createElement('div');
        item.className = 'ocr-result-item';
        const label = document.createElement('span');
        label.textContent = field.name || field.fieldName || `필드 ${index + 1}`;
        const value = document.createElement('strong');
        value.textContent = field.inferText ?? field.value ?? '-';
        item.append(label, value);
        ocrResultList.appendChild(item);
      });
      ocrResultList.appendChild(renderOcrRegistration(candidates, fields.length, currentTime));
      ocrResultPanel.hidden = false;
      screenshotStatus.textContent = `${fields.length}개 항목을 인식했습니다. 등록할 보스와 서버를 확인해주세요.`;
    } catch (error) {
      screenshotStatus.textContent = error.message || 'OCR 분석 중 오류가 발생했습니다.';
    } finally {
      screenshotAnalyzeBtn.disabled = false;
      screenshotAnalyzeBtn.textContent = originalLabel;
    }
  });

  ['dragenter', 'dragover'].forEach(eventName => {
    screenshotDropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      screenshotDropzone.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach(eventName => {
    screenshotDropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      screenshotDropzone.classList.remove('dragover');
    });
  });
  screenshotDropzone.addEventListener('drop', (event) => prepareScreenshot(event.dataTransfer.files[0]));
  if (myRole !== 'MASTER') {
    screenshotInputTab.hidden = true;
  }
  setInputMode(localStorage.getItem(INPUT_MODE_STORAGE_KEY) === 'screenshot' ? 'screenshot' : 'direct');
  if (myRole === 'MASTER') loadOcrTemplates();

  // --- Server Time Sync ---
  let serverTimeOffset = 0;
  async function syncServerTime() {
    try {
      const start = Date.now();
      const res = await fetch('/api/v1/time');
      const data = await res.json();
      const end = Date.now();
      const rtt = end - start;
      const serverTime = Number(data?.epochMs ?? data?.serverTime);
      if (!res.ok || !Number.isFinite(serverTime)) {
        throw new Error(`Invalid server time response (${res.status})`);
      }
      // Offset = (ServerTime + RTT/2) - ClientTime
      const nextOffset = (serverTime + (rtt / 2)) - end;
      if (!Number.isFinite(nextOffset)) {
        throw new Error('Invalid server time offset');
      }
      serverTimeOffset = nextOffset;
    } catch (e) {
      console.warn("Failed to sync server time, using local time.");
    }
  }
  syncServerTime();
  // Sync every 5 minutes to stay accurate
  setInterval(syncServerTime, 5 * 60 * 1000);

  function getNow() {
    const offset = Number.isFinite(serverTimeOffset) ? serverTimeOffset : 0;
    return new Date(Date.now() + offset);
  }

  const SEOUL_TIME_ZONE = 'Asia/Seoul';
  const seoulDateTimeFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: SEOUL_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });

  const getSeoulDateParts = (timestamp = getNow().getTime()) => {
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) {
      console.warn('[Time] Invalid timestamp; using current time.', timestamp);
      date.setTime(getNow().getTime());
    }
    const parts = {};
    seoulDateTimeFormatter.formatToParts(date).forEach(part => {
      if (part.type !== 'literal') parts[part.type] = Number(part.value);
    });
    return {
      year: parts.year,
      month: parts.month,
      day: parts.day,
      hour: parts.hour,
      minute: parts.minute,
      second: parts.second
    };
  };

  // Korea Standard Time is UTC+09:00 year-round. Store every schedule as a
  // UTC timestamp, while interpreting calendar input and output as Seoul time.
  const getSeoulTimestamp = (year, month, day, hour = 0, minute = 0, second = 0, millisecond = 0) =>
    Date.UTC(year, month - 1, day, hour, minute, second, millisecond) - (9 * 60 * 60 * 1000);

  const getSeoulWeekdayIndex = (parts) => new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();

  const formatSeoulDate = (timestamp, options) => new Intl.DateTimeFormat('ko-KR', {
    ...options,
    timeZone: SEOUL_TIME_ZONE
  }).format(new Date(timestamp));

  // --- Voice Notification State ---
  const voiceToggle = document.getElementById('voice-toggle');
  const voiceTestBtn = document.getElementById('voice-test-btn');

  // Save preference per user nickname
  const voiceKey = `voice_enabled_${myNickname}`;
  const savedVoice = localStorage.getItem(voiceKey);
  let voiceEnabled = (savedVoice === null) ? true : (savedVoice === 'true');
  if (voiceToggle) voiceToggle.checked = voiceEnabled;
  const playedVoiceKeys = new Set();
  let hasInitialScrolled = false;
  let lastScheduleHash = "";

  let viewMode = localStorage.getItem('viewMode') || 'normal';
  let allSchedulesCache = [];
  const selectedRenderTypes = new Set(['공통', '본섭', '침공', '고정']);

  // Hidden slots rather than shown slots, so a newly added server is visible.
  const hiddenInvasionSlots = new Set();

  const applyRenderFilters = (schedules) => {
    if (!Array.isArray(schedules)) return [];
    return schedules.filter(item => selectedRenderTypes.has(item.type)
      && !(isInvasionItem(item) && hiddenInvasionSlots.has(getInvasionServerSlot(item))));
  };

  // Per-server chips appear next to the 침공 chip only while 2+ servers exist.
  const renderInvasionServerFilters = () => {
    const filterGroup = document.getElementById('render-filters');
    if (!filterGroup) return;
    filterGroup.querySelectorAll('.invasion-server-filter').forEach(chip => chip.remove());
    if (!hasMultipleInvasionServers()) {
      hiddenInvasionSlots.clear();
      return;
    }
    const knownSlots = new Set(invasionServers.map(server => server.slot));
    Array.from(hiddenInvasionSlots).forEach(slot => { if (!knownSlots.has(slot)) hiddenInvasionSlots.delete(slot); });
    const anchor = filterGroup.querySelector('.render-filter-chk[value="침공"]')?.closest('.filter-chip');
    let insertAfter = anchor;
    invasionServers.forEach(server => {
      const chip = document.createElement('label');
      chip.className = 'filter-chip invasion-server-filter';
      chip.title = `침공 서버 ${server.slot}번`;
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = !hiddenInvasionSlots.has(server.slot);
      input.dataset.invasionServer = String(server.slot);
      const name = document.createElement('span');
      name.textContent = server.name;
      const count = document.createElement('b');
      count.className = 'filter-count';
      count.dataset.countForInvasionServer = String(server.slot);
      count.textContent = '0';
      chip.append(input, name, count);
      input.addEventListener('change', () => {
        if (input.checked) hiddenInvasionSlots.delete(server.slot);
        else hiddenInvasionSlots.add(server.slot);
        lastScheduleHash = '';
        rerenderFromCache();
      });
      if (insertAfter) insertAfter.after(chip);
      else filterGroup.appendChild(chip);
      insertAfter = chip;
    });
  };

  const syncRenderFilterCheckboxes = () => {
    renderFilterCheckboxes.forEach(chk => {
      chk.checked = selectedRenderTypes.has(chk.value);
    });
  };

  const rerenderFromCache = () => {
    renderSchedules(allSchedulesCache);
    updateImminentHighlight();
  };

  syncRenderFilterCheckboxes();
  renderFilterCheckboxes.forEach(chk => {
    chk.addEventListener('change', () => {
      if (chk.checked) {
        selectedRenderTypes.add(chk.value);
      } else {
        selectedRenderTypes.delete(chk.value);
      }
      rerenderFromCache();
    });
  });

  const toggleViewBtn = document.getElementById('toggle-view-btn');
  const updateToggleUI = () => {
    if (!toggleViewBtn) return;
    toggleViewBtn.innerHTML = viewMode === 'normal'
      ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6h16M4 12h16M4 18h7"/></svg> 간략히 보기'
      : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg> 상세히 보기';
  };
  if (toggleViewBtn) {
    updateToggleUI();
    toggleViewBtn.addEventListener('click', () => {
      viewMode = viewMode === 'normal' ? 'compact' : 'normal';
      localStorage.setItem('viewMode', viewMode);
      updateToggleUI();
      fetchSchedules(); // Re-render
    });
  }

  let globalAudioCtx = null;
  const playBeep = () => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!globalAudioCtx) globalAudioCtx = new AudioCtx();

      if (globalAudioCtx.state === 'suspended') globalAudioCtx.resume();

      const osc = globalAudioCtx.createOscillator();
      const gain = globalAudioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(500, globalAudioCtx.currentTime);
      gain.gain.setValueAtTime(0.1, globalAudioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, globalAudioCtx.currentTime + 0.1);
      osc.connect(gain);
      gain.connect(globalAudioCtx.destination);
      osc.start();
      osc.stop(globalAudioCtx.currentTime + 0.1);
    } catch (e) {
      console.warn("playBeep error:", e);
    }
  };

  const playGoogleTTS = (text) => {
    if (!voiceEnabled) return;
    console.log(`[TTS Alert] Attempting to speak: ${text}`);
    showToast(`📢 ${text}`);

    // Play beep to wake up audio context
    playBeep();

    if ('speechSynthesis' in window) {
      // Small delay after beep before TTS
      setTimeout(() => {
        window.speechSynthesis.cancel();

        setTimeout(() => {
          const utterance = new SpeechSynthesisUtterance(text);
          utterance.lang = 'ko-KR';
          utterance.rate = 1.0;
          utterance.pitch = 1.0;
          utterance.volume = 1.0;

          const voices = window.speechSynthesis.getVoices();
          const koVoice = voices.find(v => v.lang.includes('ko'));
          if (koVoice) utterance.voice = koVoice;

          window.speechSynthesis.resume();
          window.speechSynthesis.speak(utterance);
        }, 50);
      }, 100);
    } else {
      console.warn("Web Speech API not supported.");
    }
  };

  // Stuck state recovery interval (Only if speaking for too long)
  let speakingStartTime = 0;
  setInterval(() => {
    if ('speechSynthesis' in window) {
      if (window.speechSynthesis.speaking) {
        if (speakingStartTime === 0) speakingStartTime = Date.now();
        // If speaking for more than 15s, it might be stuck
        if (Date.now() - speakingStartTime > 15000) {
          window.speechSynthesis.pause();
          window.speechSynthesis.resume();
          speakingStartTime = Date.now(); // reset
        }
      } else {
        speakingStartTime = 0;
      }
    }
  }, 5000);

  // Pre-load voices
  if ('speechSynthesis' in window) {
    window.speechSynthesis.getVoices();
  }

  if (voiceToggle) {
    voiceToggle.addEventListener('change', (e) => {
      voiceEnabled = e.target.checked;
      localStorage.setItem(voiceKey, voiceEnabled);
      showToast(`웹 음성 알림이 ${voiceEnabled ? '켜졌습니다' : '꺼졌습니다'}`);
    });
  }

  if (voiceTestBtn) {
    voiceTestBtn.addEventListener('click', () => {
      playGoogleTTS("보스 스케줄 음성 테스트입니다. 소리가 잘 들리우?");
    });
  }

  const updateImminentHighlight = () => {
    const rows = document.querySelectorAll('.schedule-row');
    const now = getNow().getTime();
    let foundImminent = false;

    rows.forEach(row => {
      const spanTime = parseInt(row.dataset.spawnTime, 10);
      row.classList.remove('imminent');
      if (!foundImminent && spanTime > now) {
        row.classList.add('imminent');
        foundImminent = true;

        // Auto-scroll on first load
        if (!hasInitialScrolled) {
          setTimeout(() => {
            row.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }, 500); // Small delay to ensure rendering is complete
          hasInitialScrolled = true;
        }
      }
    });
  };

  const updateSystemTimers = () => {
    const now = getNow();
    const nowMs = now.getTime();

    // 1. Update Main Clock
    if (currentTimeDisplay) {
      const seoulNow = getSeoulDateParts(now.getTime());
      const hh = String(seoulNow.hour).padStart(2, '0');
      const mm = String(seoulNow.minute).padStart(2, '0');
      const ss = String(seoulNow.second).padStart(2, '0');
      currentTimeDisplay.textContent = `${hh}:${mm}:${ss}`;
    }

    // 2. Update Countdowns
    document.querySelectorAll('.row-remaining').forEach(el => {
      const row = el.closest('.schedule-row');
      const bossName = row ? row.dataset.bossName : null;
      // Read the server name as the type ("강글 파르바 5분 전") when it is shown.
      const bossType = row ? (row.dataset.invasionServerName || row.dataset.bossType) : null;
      const voiceServer = row?.dataset.invasionServer || '';
      const spawnTime = parseInt(el.dataset.spawnTime);
      const diff = spawnTime - nowMs;

      if (diff > 0 && diff <= 59 * 60 * 1000) {
        const totalSecs = Math.floor(diff / 1000);
        const mins = Math.floor(totalSecs / 60);
        const secs = totalSecs % 60;
        el.textContent = `-${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

        // --- Voice Trigger (Precise Timing: 5:00, 1:00, 0:00) ---
        if (bossName) {
          const targets = [{ s: 300, m: 5 }, { s: 60, m: 1 }, { s: 0, m: 0 }];
          targets.forEach(t => {
            // VERY STRICT: Only trigger if we are within 2 seconds of the exact target
            // For example, trigger between 300s and 298s.
            if (totalSecs <= t.s && totalSecs > t.s - 3) {
              const voiceKey = `${bossName}_${voiceServer}_${el.dataset.spawnTime}_${t.m}min_v6`; // Key change to force re-play after fix
              if (!playedVoiceKeys.has(voiceKey)) {
                const typeLabel = bossType ? `${bossType} ` : '';
                const message = t.m === 0 ? `${typeLabel}${bossName} 타임입니다.` : `${typeLabel}${bossName} ${t.m}분 전입니다.`;
                console.log(`[TTS Match] Boss: ${bossName}, Current: ${totalSecs}s, Target: ${t.s}s`);
                playGoogleTTS(message);
                playedVoiceKeys.add(voiceKey);
                setTimeout(() => playedVoiceKeys.delete(voiceKey), 60000);
              }
            }
          });
        }
      } else {
        el.textContent = '';
      }
    });

    // 3. Update Imminent Highlight
    updateImminentHighlight();
  };
  setInterval(updateSystemTimers, 1000);
  updateSystemTimers();

  const showToast = (message) => {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      document.body.appendChild(container);
    }
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    container.appendChild(toast);

    // Trigger reflow to ensure animation plays
    void toast.offsetWidth;
    toast.classList.add('show');

    setTimeout(() => {
      toast.classList.remove('show');
      toast.classList.add('hide');
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  };

  const isSidebarOpen = () => (window.innerWidth <= 768
    ? layout.classList.contains('sidebar-mobile-open')
    : !layout.classList.contains('sidebar-closed'));
  const syncSidebarToggle = () => {
    sidebarToggle?.setAttribute('aria-expanded', String(isSidebarOpen()));
  };
  const toggleSidebar = () => {
    const isClosed = layout.classList.toggle('sidebar-closed');
    mainContent.classList.toggle('sidebar-closed', isClosed);
    if (window.innerWidth <= 768) {
      layout.classList.toggle('sidebar-mobile-open');
    }
    syncSidebarToggle();
  };

  // 중간 폭(내비 + 입력 패널이 시간표를 좁히는 화면)에서는 입력 패널을 닫은 채로 시작합니다.
  if (window.innerWidth > 768 && window.innerWidth < 1280) {
    layout.classList.add('sidebar-closed');
    mainContent.classList.add('sidebar-closed');
  }
  syncSidebarToggle();

  sidebarToggle.addEventListener('click', toggleSidebar);
  sidebarClose.addEventListener('click', toggleSidebar);

  let BOSS_DATA = [];
  let FIXED_EVENTS = [];
  let reopenGuildDungeonSettings = false;
  let layoutListenersBound = false;


  let participationTargetIds = new Set();
  let participantsMap = {};
  let participationClosedKeys = new Set();

  // --- Invasion servers ---
  // A guild runs 1~5 invasion servers. Schedules and votes are tied to the
  // slot number, so a rename keeps every record. Slot 1 always exists.
  const INVASION_TYPE = '침공';
  const MAX_INVASION_SERVERS = 5;
  let invasionServers = [];
  let reopenInvasionServerSettings = false;

  const isInvasionItem = (item) => item?.type === INVASION_TYPE;
  const getInvasionServerSlot = (item) => {
    if (!isInvasionItem(item)) return null;
    const slot = Number(item.invasionServer);
    return Number.isInteger(slot) && slot >= 1 ? slot : 1;
  };
  // A deleted server comes back with a null name; show its number instead.
  const getInvasionServerName = (slot, fallbackName = null) =>
    fallbackName
      || invasionServers.find(server => server.slot === slot)?.name
      || `${INVASION_TYPE}${slot}`;
  const getInvasionServerLabel = (item) => {
    const slot = getInvasionServerSlot(item);
    return slot === null ? '' : getInvasionServerName(slot, item.invasionServerName);
  };
  // With a single server still named 침공1 the label adds nothing.
  const shouldShowInvasionServerLabel = (item) => {
    const slot = getInvasionServerSlot(item);
    if (slot === null) return false;
    return invasionServers.length > 1 || slot !== 1
      || getInvasionServerLabel(item) !== `${INVASION_TYPE}1`;
  };
  const hasMultipleInvasionServers = () => invasionServers.length > 1;
  // Adds invasionServer to a request body only for invasion bosses.
  const withInvasionServer = (body, item) => {
    const slot = getInvasionServerSlot(item);
    return slot === null ? body : { ...body, invasionServer: slot };
  };

  const describeBoss = (item) =>
    shouldShowInvasionServerLabel(item) ? `[${getInvasionServerLabel(item)}] ${item.boss}` : item.boss;

  const fetchInvasionServers = async () => {
    try {
      const res = await fetch('/api/v1/invasion-servers', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.status === 401) return handleAuthError();
      if (!res.ok) {
        // An API without this feature answers 404; behave as a single server.
        invasionServers = [];
        return;
      }
      const data = await res.json();
      invasionServers = (Array.isArray(data) ? data : [])
        .map(server => ({ slot: Number(server.slot), name: String(server.name || '') }))
        .filter(server => Number.isInteger(server.slot) && server.slot >= 1)
        .sort((a, b) => a.slot - b.slot);
    } catch (e) {
      console.error('Failed to fetch invasion servers', e);
    }
  };

  const INVASION_SERVER_ERROR_MESSAGES = {
    INVASION_SERVER_LIMIT: `침공 서버는 최대 ${MAX_INVASION_SERVERS}개까지 만들 수 있습니다.`,
    INVASION_SERVER_NAME_DUPLICATED: '같은 이름의 침공 서버가 이미 있습니다.',
    INVASION_SERVER_NAME_INVALID: "서버 이름은 앞뒤 공백을 뺀 1~20자로, '|' 없이 입력해 주세요.",
    INVASION_SERVER_DEFAULT_REQUIRED: '1번 침공 서버는 삭제할 수 없습니다. 이름만 바꿀 수 있습니다.',
    INVASION_SERVER_NOT_FOUND: '해당 침공 서버가 없습니다. 다른 운영진이 삭제했을 수 있어 목록을 다시 불러옵니다.',
    INVASION_SERVER_NOT_ALLOWED: '침공 보스에만 서버를 지정할 수 있습니다.',
    FORBIDDEN: '침공 서버는 길드장과 운영진만 변경할 수 있습니다.'
  };
  const getInvasionServerErrorMessage = (data, fallback = '침공 서버를 변경하지 못했습니다.') =>
    INVASION_SERVER_ERROR_MESSAGES[data?.errorCode] || data?.error || fallback;

  // A rename or delete changes card labels, form selectors and the current
  // schedules (a deleted server loses them), so reload all of it.
  const reloadAfterInvasionServerChange = async () => {
    reopenInvasionServerSettings = true;
    await fetchInvasionServers();
    renderInvasionServerFilters();
    lastScheduleHash = '';
    await fetchSchedules();
    if (!isDeputyAccount) renderForms();
  };

  // Same rule as the API: slots 2~5 use 침공#<slot> as the vote type segment,
  // slot 1 and other bosses keep the original type|region|boss|spawnTime key.
  const getParticipationVoteKey = (item) => {
    const slot = getInvasionServerSlot(item);
    const typeSegment = slot !== null && slot >= 2 ? `${INVASION_TYPE}#${slot}` : item.type;
    return `${typeSegment}|${item.region}|${item.boss}|${item.spawnTime}`;
  };

  const STORAGE_KEY_INPUTS = 'odin_boss_inputs_v7';

  const getTodayString = () => {
    const today = getSeoulDateParts();
    return `${today.year}-${String(today.month).padStart(2, '0')}-${String(today.day).padStart(2, '0')}`;
  };

  const loadSavedInputs = () => {
    const dataStr = localStorage.getItem(STORAGE_KEY_INPUTS);
    if (!dataStr) return { chapters: {} };
    try {
      const data = JSON.parse(dataStr);
      return data[getTodayString()] || { chapters: {} };
    } catch (e) {
      return { chapters: {} };
    }
  };

  const saveInputsToStorage = () => {
    const currentState = { chapters: {} };

    document.querySelectorAll('.chapter-idx').forEach(form => {
      const chapterId = form.dataset.chapterId;
      const subState = { baseTime: '', bosses: {} };

      const baseInput = form.querySelector('.base-time-input');
      if (baseInput) subState.baseTime = baseInput.value;
      const serverSelect = form.querySelector('.invasion-server-select');
      if (serverSelect) subState.invasionServer = Number(serverSelect.value);

      form.querySelectorAll('.boss-input').forEach(bInput => {
        subState.bosses[bInput.dataset.bossName] = bInput.value;
      });

      currentState.chapters[chapterId] = subState;
    });

    const dataStr = localStorage.getItem(STORAGE_KEY_INPUTS);
    let allData = {};
    if (dataStr) {
      try { allData = JSON.parse(dataStr); } catch (e) { }
    }
    allData[getTodayString()] = currentState;
    localStorage.setItem(STORAGE_KEY_INPUTS, JSON.stringify(allData));
  };

  // --- Backend Sync Functions ---
  let customBossesList = [];

  const normalizeBossDefinitionId = (value) => {
    const id = Number(value);
    return Number.isInteger(id) && id > 0 ? id : null;
  };

  const escapeHtml = (value) => String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');

  const getBossDefinitionId = (item) => {
    const directId = normalizeBossDefinitionId(item?.bossDefinitionId ?? item?.boss_definition_id);
    if (directId !== null) return directId;

    const definition = customBossesList.find(boss =>
      boss.type === item?.type && boss.region === item?.region && boss.boss === item?.boss
    );
    return definition ? normalizeBossDefinitionId(definition.id) : null;
  };

  const fetchCustomBosses = async () => {
    try {
      const res = await fetch('/api/v1/bosses', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.status === 401) return handleAuthError();
      if (res.ok) {
        customBossesList = await res.json();
        BOSS_DATA = [];
        FIXED_EVENTS = [];

        // Merge into BOSS_DATA
        customBossesList.filter(b => b.type !== '고정').forEach(cb => {
          let cat = BOSS_DATA.find(c => c.type === cb.type);
          if (!cat) {
            cat = { type: cb.type, color: cb.color || null, regions: [] };
            BOSS_DATA.push(cat);
          }
          let reg = cat.regions.find(r => r.name === cb.region);
          if (!reg) {
            reg = { name: cb.region, bosses: [] };
            cat.regions.push(reg);
          }
          if (!reg.bosses.includes(cb.boss)) {
            reg.bosses.push(cb.boss);
          }
        });

        // Merge into FIXED_EVENTS
        customBossesList.filter(b => b.type === '고정').forEach(cb => {
          if (!FIXED_EVENTS.find(f => f.boss === cb.boss && f.timeStr === cb.timeStr)) {
            FIXED_EVENTS.push({
              id: cb.id,
              bossDefinitionId: cb.id,
              type: '고정',
              region: cb.region,
              boss: cb.boss,
              timeStr: cb.timeStr,
              days: cb.days ? cb.days.split(',') : ['월', '화', '수', '목', '금', '토', '일'],
              // Set only for rules that change over time (길던). Occurrences
              // before this moment followed an older rule, so never build them
              // from the current days/time.
              effectiveAt: Number.isFinite(Number(cb.effectiveAt)) && cb.effectiveAt !== null ? Number(cb.effectiveAt) : null
            });
          }
        });
      }
    } catch (e) { console.error('Failed to fetch custom bosses', e); }
  };

  const fetchParticipationData = async () => {
    try {
      const [tRes, pRes, sRes] = await Promise.all([
        fetch('/api/v1/participation-targets', { headers: { 'Authorization': `Bearer ${token}` } }),
        fetch('/api/v1/participants', { headers: { 'Authorization': `Bearer ${token}` } }),
        fetch('/api/v1/participation-states', { headers: { 'Authorization': `Bearer ${token}` } })
      ]);
      if (tRes.status === 401 || pRes.status === 401 || sRes.status === 401) return handleAuthError();
      if (tRes.ok) {
        const targetData = await tRes.json();
        const targetIds = Array.isArray(targetData)
          ? targetData
          : (targetData?.bossDefinitionIds || []);
        participationTargetIds = new Set(
          targetIds.map(normalizeBossDefinitionId).filter(id => id !== null)
        );
      }
      if (pRes.ok) participantsMap = await pRes.json();
      if (sRes.ok) participationClosedKeys = new Set(await sRes.json());
    } catch (err) { console.error('Failed to fetch participation data', err); }
  };

  const fetchSchedules = async () => {
    try {
      await fetchParticipationData();
      const res = await fetch('/api/v1/schedules', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.status === 401) return handleAuthError();
      const data = await res.json();

      const fixedAndShared = [...data];
      injectFixedEventsInto(fixedAndShared);
      // Same boss on several invasion servers may share a time; keep server order.
      fixedAndShared.sort((a, b) => a.spawnTime - b.spawnTime
        || String(a.boss).localeCompare(String(b.boss), 'ko')
        || (getInvasionServerSlot(a) ?? 0) - (getInvasionServerSlot(b) ?? 0));
      allSchedulesCache = fixedAndShared;

      // Memory Optimization: Only render if data has changed
      // We use a simple JSON hash to detect deep changes in schedules or participation
      const currentHash = JSON.stringify(fixedAndShared) + JSON.stringify(participantsMap) + JSON.stringify(Array.from(participationTargetIds).sort((a, b) => a - b)) + JSON.stringify(Array.from(participationClosedKeys).sort()) + viewMode + JSON.stringify(Array.from(selectedRenderTypes).sort()) + JSON.stringify(invasionServers) + JSON.stringify(Array.from(hiddenInvasionSlots).sort());
      if (currentHash !== lastScheduleHash) {
        console.log('[Sync] Data changed, re-rendering schedules.');
        renderSchedules(allSchedulesCache);
        lastScheduleHash = currentHash;
      }

      updateImminentHighlight();
    } catch (e) {
      console.error('Failed to fetch schedules', e);
    }
  };

  const uploadSchedules = async (newItems) => {
    try {
      const schedules = newItems.map(item => {
        const definition = customBossesList.find(boss =>
          boss.type === item.type && boss.region === item.region && boss.boss === item.boss
        );
        return definition ? { ...item, bossDefinitionId: definition.id } : null;
      });
      if (schedules.some(item => item === null)) {
        alert('등록할 보스 정의를 찾지 못했습니다. 보스 목록을 새로고침해 주세요.');
        return false;
      }
      const res = await fetch('/api/v1/schedules', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ schedules })
      });
      if (res.status === 401) return handleAuthError();
      if (res.ok) {
        fetchSchedules();
        return true;
      } else {
        const data = await res.json().catch(() => ({}));
        if (String(data.errorCode || '').startsWith('INVASION_SERVER_')) {
          alert('등록 실패: ' + getInvasionServerErrorMessage(data, '침공 서버를 확인해 주세요.'));
          await reloadAfterInvasionServerChange();
          return false;
        }
        alert('등록 실패: ' + (data.error || '알 수 없는 오류'));
        return false;
      }
    } catch (e) {
      console.error('Failed to upload schedules', e);
      alert('서버 통신 오류: ' + e.message);
      return false;
    }
  };

  const clearServerSchedules = async () => {
    if (!confirm('공유된 모든 데이터를 초기화하시겠습니까?')) return;
    try {
      const res = await fetch('/api/v1/schedules', {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.status === 401) return handleAuthError();
      if (res.ok) fetchSchedules();
    } catch (e) {
      console.error('Failed to clear schedules', e);
    }
  };

  const deleteScheduleOnServer = async (id) => {
    try {
      const res = await fetch(`/api/v1/schedules/${id}`, {
        method: 'DELETE',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.status === 401) return handleAuthError();
      if (res.ok) fetchSchedules();
    } catch (e) {
      console.error('Failed to delete schedule', e);
    }
  };

  const cutBoss = async (item) => {
    try {
      const res = await fetch('/api/v1/schedules/cut', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify(withInvasionServer({
          type: item.type,
          region: item.region,
          boss: item.boss
        }, item))
      });
      if (res.status === 401) return handleAuthError();
      if (res.ok) {
        showToast(`${describeBoss(item)} 컷 확인! 다음 젠이 예약되었습니다.`);
        fetchSchedules();
      } else {
        const data = await res.json();
        alert(data.error || '컷 처리 실패');
      }
    } catch (e) {
      console.error('Failed to cut boss', e);
    }
  };

  const renderForms = () => {
    const savedState = loadSavedInputs();
    formContainer.innerHTML = '';

    BOSS_DATA.forEach((category, cIdx) => {
      category.regions.forEach((region, rIdx) => {
        const chapterId = `ch_${cIdx}_${rIdx}`;
        let chapterState = savedState.chapters[chapterId] || { baseTime: '', bosses: {} };

        const wrapper = document.createElement('div');
        wrapper.className = 'accordion-item';

        const header = document.createElement('button');
        header.className = `accordion-header ${category.type}`;
        const colorStyle = category.color ? `style="color: ${category.color}; background: ${category.color}20;"` : '';
        header.innerHTML = `
          <span>
            <span class="tag" ${colorStyle}>[${category.type}]</span> 
            ${region.name}
          </span>
          <svg class="accordion-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2">
            <path d="M6 9l6 6 6-6" />
          </svg>
        `;

        const content = document.createElement('div');
        content.className = 'accordion-content chapter-idx';
        content.dataset.chapterId = chapterId;
        content.dataset.type = category.type;
        content.dataset.region = region.name;

        let bossesHtml = '<div class="boss-list-container">';
        region.bosses.forEach(boss => {
          const val = chapterState.bosses[boss] || '';
          bossesHtml += `
            <div class="form-row boss-row" data-boss-name="${boss}">
              <div style="display:flex; align-items:center; gap:8px; min-width: 90px; flex-shrink: 0;">
                <label style="width: auto; margin: 0;">${boss}</label>
              </div>
              <input type="text" class="boss-input" data-boss-name="${boss}" value="${val}" placeholder="2410 또는 10분 20초" style="flex: 1; min-width: 0;" />
            </div>
          `;
        });
        bossesHtml += '</div>';

        // Invasion chapters pick the server the times belong to. With a single
        // server the selector stays hidden and the request omits invasionServer.
        let serverSelectHtml = '';
        if (category.type === INVASION_TYPE && hasMultipleInvasionServers()) {
          const savedSlot = Number(chapterState.invasionServer);
          const selectedSlot = invasionServers.some(server => server.slot === savedSlot) ? savedSlot : invasionServers[0].slot;
          serverSelectHtml = `
            <div class="form-group invasion-server-group">
              <label for="${chapterId}_server" style="margin-bottom: 6px;">침공 서버</label>
              <select id="${chapterId}_server" class="invasion-server-select">
                ${invasionServers.map(server => `<option value="${server.slot}"${server.slot === selectedSlot ? ' selected' : ''}>${escapeHtml(server.name)}</option>`).join('')}
              </select>
            </div>`;
        }

        content.innerHTML = `
          <div class="accordion-body">
            ${serverSelectHtml}
            <div class="form-group">
              <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom: 6px; gap: 8px;">
                <label style="margin:0; flex: 1; word-break: keep-all; line-height: 1.3;">기준 시간 (비워두면 계산 시점 자동 반영)</label>
              </div>
              <input type="text" class="base-time-input" value="${chapterState.baseTime || ''}" placeholder="예: 11:34:01" />
            </div>
            ${bossesHtml}
            <button class="secondary-btn apply-chapter-btn">이 챕터만 적용</button>
          </div>
        `;

        header.addEventListener('click', () => {
          const isActive = header.classList.contains('active');
          if (isActive) {
            header.classList.remove('active');
            content.classList.remove('open');
          } else {
            header.classList.add('active');
            content.classList.add('open');
          }
        });

        const applyChapBtn = content.querySelector('.apply-chapter-btn');
        applyChapBtn.addEventListener('click', () => {
          processAll([chapterId]);
        });

        wrapper.appendChild(header);
        wrapper.appendChild(content);
        formContainer.appendChild(wrapper);

      });
    });

    // Same rule as the API (participation targets and 길던 writes are MASTER·ADMIN
    // only); legacy Korean role names and the 'master' username no longer apply.
    if (canManageSchedule && !isDeputyAccount) {
      const adminWrapper = document.createElement('div');
      adminWrapper.className = 'accordion-item';

      const adminHeader = document.createElement('button');
      adminHeader.className = 'accordion-header 본섭';
      adminHeader.innerHTML = `
          <span>
            <span class="tag" style="background: rgba(242, 183, 5, 0.22); color: var(--primary-color);">[관리]</span> 참여 보스 설정
            <span class="participation-header-count" id="participation-header-count">${participationTargetIds.size}개 선택</span>
          </span>
          <svg class="accordion-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2">
            <path d="M6 9l6 6 6-6" />
          </svg>
      `;

      const adminContent = document.createElement('div');
      adminContent.className = 'accordion-content participation-settings-content';

      const participationTypeOrder = ['공통', '본섭', '침공', '고정'];
      const participationDefinitions = customBossesList
        .filter(boss => boss && boss.boss && normalizeBossDefinitionId(boss.id) !== null)
        .slice()
        .sort((a, b) => {
          const typeDiff = (participationTypeOrder.indexOf(a.type) === -1 ? participationTypeOrder.length : participationTypeOrder.indexOf(a.type))
            - (participationTypeOrder.indexOf(b.type) === -1 ? participationTypeOrder.length : participationTypeOrder.indexOf(b.type));
          if (typeDiff !== 0) return typeDiff;
          const regionDiff = String(a.region || '').localeCompare(String(b.region || ''), 'ko');
          if (regionDiff !== 0) return regionDiff;
          return String(a.boss).localeCompare(String(b.boss), 'ko');
        });

      const participationTypeCounts = participationDefinitions.reduce((counts, definition) => {
        const type = definition.type || '공통';
        counts[type] = (counts[type] || 0) + 1;
        return counts;
      }, {});
      const participationFilterTypes = [
        ...participationTypeOrder.filter(type => participationTypeCounts[type]),
        ...Array.from(new Set(participationDefinitions.map(definition => definition.type || '공통')))
          .filter(type => !participationTypeOrder.includes(type))
      ];

      const participationFilterHtml = participationFilterTypes.map(type => {
        const count = participationTypeCounts[type] || 0;
        return `
          <button type="button" class="participation-type-filter" data-target-type="${escapeHtml(type)}" aria-pressed="false">
            <span>${escapeHtml(type)}</span><strong>${count}</strong>
          </button>
        `;
      }).join('');

      const checkboxesHtml = participationDefinitions.map(definition => {
        const definitionId = normalizeBossDefinitionId(definition.id);
        const checked = participationTargetIds.has(definitionId) ? 'checked' : '';
        const typeLabel = definition.type || '공통';
        const regionLabel = definition.region || '공통';
        const searchText = [typeLabel, definition.boss, regionLabel].join(' ').toLowerCase();
        const inputId = `target-boss-${definitionId}`;
        return `
          <label class="participation-option${checked ? ' is-selected' : ''}" data-target-row data-type="${escapeHtml(typeLabel)}" data-search="${escapeHtml(searchText)}" for="${inputId}">
            <input id="${inputId}" type="checkbox" class="target-boss-chk" data-boss-definition-id="${definitionId}" ${checked}>
            <span class="participation-option-copy">
              <span class="participation-option-name">${escapeHtml(definition.boss)}</span>
              <span class="participation-option-meta">
                <span class="participation-type-badge" data-type="${escapeHtml(typeLabel)}">${escapeHtml(typeLabel)}</span>
                <span>${escapeHtml(regionLabel)}</span>
              </span>
            </span>
          </label>
         `;
      }).join('');

      const initialSelectedCount = participationDefinitions
        .filter(definition => participationTargetIds.has(normalizeBossDefinitionId(definition.id)))
        .length;

      adminContent.innerHTML = `
        <div class="accordion-body participation-settings-body">
          <div class="participation-intro">
            <p>같은 이름의 보스도 본섭·침공 항목을 각각 선택할 수 있습니다. 체크한 항목의 스케줄에만 [참여] 기능이 노출됩니다.</p>
            <div class="participation-selection-summary" aria-live="polite">
              <strong id="participation-selected-count">${initialSelectedCount}개 선택</strong>
              <span id="participation-total-count">전체 ${participationDefinitions.length}개</span>
            </div>
          </div>
          <div class="participation-search">
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-4-4"></path></svg>
            <input id="participation-search-input" class="participation-search-input" type="search" placeholder="보스명 또는 지역 검색" autocomplete="off">
            <button id="participation-search-clear" class="participation-search-clear" type="button" aria-label="검색어 지우기" hidden>×</button>
          </div>
          <div class="participation-filter-toolbar">
            <div class="participation-type-filters" role="group" aria-label="보스 타입 필터">
              ${participationFilterHtml}
            </div>
            <div class="participation-bulk-actions">
              <button type="button" class="participation-bulk-btn" data-target-bulk="select">현재 목록 전체 선택</button>
              <button type="button" class="participation-bulk-btn" data-target-bulk="clear">현재 목록 해제</button>
            </div>
          </div>
          <div class="participation-boss-list" id="participation-boss-list">
            ${checkboxesHtml}
            <div class="participation-empty" id="participation-empty"${participationDefinitions.length ? ' hidden' : ''}>조건에 맞는 보스가 없습니다.</div>
          </div>
          <div class="participation-save-bar">
            <span id="participation-save-status" class="participation-save-status">저장됨</span>
            <button id="save-participation-btn" class="secondary-btn participation-save-btn" type="button" disabled>설정 저장</button>
          </div>
        </div>
      `;

      adminHeader.addEventListener('click', () => {
        const isActive = adminHeader.classList.contains('active');
        if (isActive) {
          adminHeader.classList.remove('active');
          adminContent.classList.remove('open');
        } else {
          adminHeader.classList.add('active');
          adminContent.classList.add('open');
        }
      });

      adminWrapper.appendChild(adminHeader);
      adminWrapper.appendChild(adminContent);
      formContainer.appendChild(adminWrapper);

      const participationRows = Array.from(adminContent.querySelectorAll('[data-target-row]'));
      const participationFilters = Array.from(adminContent.querySelectorAll('[data-target-type]'));
      const participationSearchInput = adminContent.querySelector('#participation-search-input');
      const participationSearchClear = adminContent.querySelector('#participation-search-clear');
      const participationEmpty = adminContent.querySelector('#participation-empty');
      const participationSelectedCount = adminContent.querySelector('#participation-selected-count');
      const participationTotalCount = adminContent.querySelector('#participation-total-count');
      const participationHeaderCount = adminHeader.querySelector('#participation-header-count');
      const participationSaveStatus = adminContent.querySelector('#participation-save-status');
      const participationSaveButton = adminContent.querySelector('#save-participation-btn');
      const knownDefinitionIds = new Set(participationDefinitions.map(definition => normalizeBossDefinitionId(definition.id)));
      let savedTargetIds = new Set(Array.from(participationTargetIds).filter(id => knownDefinitionIds.has(id)));
      let activeParticipationType = '';
      let isSavingParticipation = false;

      const areTargetIdSetsEqual = (left, right) =>
        left.size === right.size && Array.from(left).every(id => right.has(id));

      const getSelectedTargetIds = () => new Set(
        participationRows
          .filter(row => row.querySelector('.target-boss-chk')?.checked)
          .map(row => normalizeBossDefinitionId(row.querySelector('.target-boss-chk').dataset.bossDefinitionId))
          .filter(id => id !== null)
      );

      const updateParticipationSummary = () => {
        const selectedIds = getSelectedTargetIds();
        const visibleRows = participationRows.filter(row => !row.hidden);
        const visibleSelectedCount = visibleRows.filter(row => row.querySelector('.target-boss-chk')?.checked).length;
        const isFiltered = Boolean(activeParticipationType) || Boolean(participationSearchInput.value.trim());
        const hasUnsavedChanges = !areTargetIdSetsEqual(selectedIds, savedTargetIds);

        participationSelectedCount.textContent = `${selectedIds.size}개 선택`;
        participationTotalCount.textContent = isFiltered
          ? `현재 ${visibleSelectedCount}/${visibleRows.length}개 선택`
          : `전체 ${participationDefinitions.length}개`;
        participationHeaderCount.textContent = `${selectedIds.size}개 선택`;
        participationSaveStatus.textContent = isSavingParticipation
          ? '저장 중…'
          : hasUnsavedChanges ? '저장되지 않은 변경사항' : '저장됨';
        participationSaveStatus.classList.toggle('is-dirty', hasUnsavedChanges);
        participationSaveButton.disabled = isSavingParticipation || !hasUnsavedChanges;
        participationSaveButton.textContent = isSavingParticipation
          ? '저장 중…'
          : hasUnsavedChanges ? '변경사항 저장' : '설정 저장';
      };

      const applyParticipationFilters = () => {
        const query = participationSearchInput.value.trim().toLowerCase();
        let visibleCount = 0;
        participationRows.forEach(row => {
          const matchesType = !activeParticipationType || row.dataset.type === activeParticipationType;
          const matchesSearch = !query || row.dataset.search.includes(query);
          row.hidden = !(matchesType && matchesSearch);
          if (!row.hidden) visibleCount += 1;
        });
        participationEmpty.hidden = visibleCount > 0;
        participationSearchClear.hidden = !query;
        updateParticipationSummary();
      };

      participationRows.forEach(row => {
        const checkbox = row.querySelector('.target-boss-chk');
        checkbox.addEventListener('change', () => {
          row.classList.toggle('is-selected', checkbox.checked);
          updateParticipationSummary();
        });
      });

      participationFilters.forEach(filter => {
        filter.addEventListener('click', () => {
          const selectedType = filter.dataset.targetType || '';
          activeParticipationType = activeParticipationType === selectedType ? '' : selectedType;
          participationFilters.forEach(button => {
            const isActive = button.dataset.targetType === activeParticipationType;
            button.classList.toggle('active', isActive);
            button.setAttribute('aria-pressed', String(isActive));
          });
          applyParticipationFilters();
        });
      });

      participationSearchInput.addEventListener('input', applyParticipationFilters);
      participationSearchClear.addEventListener('click', () => {
        participationSearchInput.value = '';
        applyParticipationFilters();
        participationSearchInput.focus();
      });

      adminContent.querySelectorAll('[data-target-bulk]').forEach(button => {
        button.addEventListener('click', () => {
          const checked = button.dataset.targetBulk === 'select';
          participationRows
            .filter(row => !row.hidden)
            .forEach(row => {
              const checkbox = row.querySelector('.target-boss-chk');
              checkbox.checked = checked;
              row.classList.toggle('is-selected', checked);
            });
          updateParticipationSummary();
        });
      });

      participationSaveButton.addEventListener('click', async () => {
        if (isSavingParticipation) return;
        const bossDefinitionIds = Array.from(getSelectedTargetIds());
        let didSave = false;
        isSavingParticipation = true;
        updateParticipationSummary();
        try {
          const r = await fetch('/api/v1/participation-targets', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
            body: JSON.stringify({ bossDefinitionIds })
          });
          if (r.status === 401) {
            handleAuthError();
            return;
          }
          if (!r.ok) {
            const data = await r.json().catch(() => ({}));
            throw new Error(data.error || '참여 보스 설정 저장에 실패했습니다.');
          }
          participationTargetIds = new Set(bossDefinitionIds);
          savedTargetIds = new Set(bossDefinitionIds);
          didSave = true;
          showToast('참여 보스 목록이 반영되었습니다.');
        } catch (e) {
          console.error('Failed to save participation targets', e);
          alert(e.message || '참여 보스 설정 저장에 실패했습니다.');
        } finally {
          isSavingParticipation = false;
          updateParticipationSummary();
        }
        if (didSave) fetchSchedules();
      });

      updateParticipationSummary();

      // --- 길던 요일·시각 설정 (MASTER·ADMIN; checked by the enclosing if) ---
      {
        const GUILD_DUNGEON_URL = '/api/v1/guild/fixed-schedules/guild-dungeon';
        const DAY_LABELS = ['월', '화', '수', '목', '금', '토', '일']; // dayOfWeek 1..7

        const dungeonWrapper = document.createElement('div');
        dungeonWrapper.className = 'accordion-item';
        const dungeonHeader = document.createElement('button');
        dungeonHeader.type = 'button';
        dungeonHeader.className = 'accordion-header 본섭';
        dungeonHeader.innerHTML = `
          <span>
            <span class="tag" style="background: rgba(242, 183, 5, 0.22); color: var(--primary-color);">[관리]</span> 길던 요일·시각
            <span class="participation-header-count" id="guild-dungeon-header-summary">불러오는 중</span>
          </span>
          <svg class="accordion-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2">
            <path d="M6 9l6 6 6-6" />
          </svg>
        `;
        const dungeonContent = document.createElement('div');
        dungeonContent.className = 'accordion-content';
        dungeonContent.innerHTML = `
          <div class="accordion-body">
            <p style="margin: 0 0 12px; color: var(--text-muted); font-size: 12px; line-height: 1.5;">
              길던은 주 1회입니다. 저장하면 저장 시점 이후 회차부터 새 요일·시각이 적용되고, 지난 투표 기록은 그대로 남습니다.
            </p>
            <div class="form-row" style="gap: 8px;">
              <label for="guild-dungeon-day" style="width: auto; margin: 0; min-width: 40px;">요일</label>
              <select id="guild-dungeon-day" style="flex: 1; min-width: 0;">
                ${DAY_LABELS.map((label, index) => `<option value="${index + 1}">${label}요일</option>`).join('')}
              </select>
            </div>
            <div class="form-row" style="gap: 8px;">
              <label for="guild-dungeon-time" style="width: auto; margin: 0; min-width: 40px;">시각</label>
              <input id="guild-dungeon-time" type="time" step="1" required style="flex: 1; min-width: 0;" />
            </div>
            <p id="guild-dungeon-status" role="status" aria-live="polite" style="margin: 8px 0; font-size: 12px; color: var(--text-muted);"></p>
            <button id="guild-dungeon-save-btn" class="secondary-btn" type="button" disabled>저장</button>
          </div>
        `;
        dungeonHeader.addEventListener('click', () => {
          const isActive = dungeonHeader.classList.toggle('active');
          dungeonContent.classList.toggle('open', isActive);
        });
        dungeonWrapper.append(dungeonHeader, dungeonContent);
        formContainer.appendChild(dungeonWrapper);
        if (reopenGuildDungeonSettings) {
          dungeonHeader.classList.add('active');
          dungeonContent.classList.add('open');
          reopenGuildDungeonSettings = false;
        }

        const daySelect = dungeonContent.querySelector('#guild-dungeon-day');
        const timeInput = dungeonContent.querySelector('#guild-dungeon-time');
        const statusText = dungeonContent.querySelector('#guild-dungeon-status');
        const saveButton = dungeonContent.querySelector('#guild-dungeon-save-btn');
        const headerSummary = dungeonHeader.querySelector('#guild-dungeon-header-summary');

        const formatEffectiveAt = (ms) => new Intl.DateTimeFormat('ko-KR', {
          timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', weekday: 'short',
          hour: '2-digit', minute: '2-digit', hour12: false
        }).format(new Date(ms));
        const normalizeTime = (value) => {
          const match = String(value || '').match(/^(\d{2}):(\d{2})(?::(\d{2}))?$/);
          return match ? `${match[1]}:${match[2]}:${match[3] || '00'}` : null;
        };
        const showSetting = (setting) => {
          if (!setting) {
            headerSummary.textContent = '미설정';
            statusText.textContent = '아직 설정하지 않았습니다. 설정 전에는 길던이 일정에 표시되지 않습니다.';
            return;
          }
          daySelect.value = String(setting.dayOfWeek);
          timeInput.value = setting.timeText;
          headerSummary.textContent = `${DAY_LABELS[setting.dayOfWeek - 1]} ${setting.timeText.slice(0, 5)}`;
          statusText.textContent = Number.isFinite(setting.effectiveAt)
            ? `현재 설정: 매주 ${DAY_LABELS[setting.dayOfWeek - 1]}요일 ${setting.timeText} (${formatEffectiveAt(setting.effectiveAt)} 이후 회차부터 적용)`
            : `현재 설정: 매주 ${DAY_LABELS[setting.dayOfWeek - 1]}요일 ${setting.timeText}`;
        };
        const updateSaveState = () => {
          saveButton.disabled = !normalizeTime(timeInput.value);
        };

        (async () => {
          try {
            const res = await fetch(GUILD_DUNGEON_URL, { headers: { 'Authorization': `Bearer ${token}` } });
            if (res.status === 401) return handleAuthError();
            const data = await res.json().catch(() => null);
            if (!res.ok) throw new Error(data?.error || '길던 설정을 불러오지 못했습니다.');
            showSetting(data);
          } catch (e) {
            console.error('Failed to load guild dungeon setting', e);
            headerSummary.textContent = '불러오기 실패';
            statusText.textContent = `${e.message} 새로고침 후 다시 시도해 주세요.`;
          } finally {
            updateSaveState();
          }
        })();

        timeInput.addEventListener('input', updateSaveState);
        timeInput.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter') return;
          // Keep the page-wide Enter handler from recalculating schedules.
          e.preventDefault();
          e.stopPropagation();
          if (!saveButton.disabled) saveButton.click();
        });
        saveButton.addEventListener('click', async () => {
          const timeText = normalizeTime(timeInput.value);
          if (!timeText) {
            statusText.textContent = '시각을 입력해 주세요.';
            return;
          }
          const dayOfWeek = Number(daySelect.value);
          const originalLabel = saveButton.textContent;
          saveButton.disabled = true;
          saveButton.textContent = '저장 중…';
          try {
            const res = await fetch(GUILD_DUNGEON_URL, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
              body: JSON.stringify({ dayOfWeek, timeText })
            });
            if (res.status === 401) return handleAuthError();
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data?.error || '길던 설정 저장에 실패했습니다.');
            showSetting(data);
            showToast(`길던을 매주 ${DAY_LABELS[dayOfWeek - 1]}요일 ${timeText}로 저장했습니다.`);
            // The boss list now carries the new 길던 rule; reload it and the
            // schedules, then rebuild the forms so the participation list
            // includes 길던 as well.
            reopenGuildDungeonSettings = true;
            await fetchCustomBosses();
            await fetchSchedules();
            renderForms();
          } catch (e) {
            console.error('Failed to save guild dungeon setting', e);
            statusText.textContent = e.message || '길던 설정 저장에 실패했습니다.';
            alert(e.message || '길던 설정 저장에 실패했습니다.');
          } finally {
            saveButton.textContent = originalLabel;
            updateSaveState();
          }
        });
      }

      // --- 침공 서버 관리 (MASTER·ADMIN; checked by the enclosing if) ---
      {
        const serverWrapper = document.createElement('div');
        serverWrapper.className = 'accordion-item';
        const serverHeader = document.createElement('button');
        serverHeader.type = 'button';
        serverHeader.className = 'accordion-header 본섭';
        serverHeader.innerHTML = `
          <span>
            <span class="tag" style="background: rgba(242, 183, 5, 0.22); color: var(--primary-color);">[관리]</span> 침공 서버
            <span class="participation-header-count">${invasionServers.length}/${MAX_INVASION_SERVERS}개</span>
          </span>
          <svg class="accordion-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--muted)" stroke-width="2">
            <path d="M6 9l6 6 6-6" />
          </svg>
        `;
        const serverContent = document.createElement('div');
        serverContent.className = 'accordion-content';
        const isFull = invasionServers.length >= MAX_INVASION_SERVERS;
        serverContent.innerHTML = `
          <div class="accordion-body invasion-server-settings">
            <p class="invasion-server-help">
              침공 서버는 최대 ${MAX_INVASION_SERVERS}개까지 운영할 수 있습니다. 일정과 투표는 서버 번호로 연결되어 이름을 바꿔도 기존 기록이 유지됩니다. 1번 서버는 삭제할 수 없습니다.
            </p>
            ${invasionServers.length === 0 ? '<p class="invasion-server-help">침공 서버 목록을 불러오지 못했습니다. 새로고침 후 다시 시도해 주세요.</p>' : ''}
            <ul class="invasion-server-list">
              ${invasionServers.map(server => `
                <li class="invasion-server-item" data-slot="${server.slot}">
                  <span class="invasion-server-slot">${server.slot}번</span>
                  <input type="text" class="invasion-server-name-input" maxlength="20" value="${escapeHtml(server.name)}" aria-label="${server.slot}번 침공 서버 이름" />
                  <button type="button" class="secondary-btn invasion-server-rename-btn" disabled>저장</button>
                  ${server.slot === 1 ? '' : '<button type="button" class="invasion-server-delete-btn" aria-label="' + server.slot + '번 침공 서버 삭제">삭제</button>'}
                </li>`).join('')}
            </ul>
            <div class="invasion-server-add">
              <input type="text" class="invasion-server-add-input" maxlength="20" placeholder="${isFull ? `최대 ${MAX_INVASION_SERVERS}개까지 추가할 수 있습니다` : '새 서버 이름 (예: 빵글)'}" aria-label="추가할 침공 서버 이름"${isFull || invasionServers.length === 0 ? ' disabled' : ''} />
              <button type="button" class="secondary-btn invasion-server-add-btn" disabled>추가</button>
            </div>
            <p class="invasion-server-status" role="status" aria-live="polite"></p>
          </div>
        `;
        serverHeader.addEventListener('click', () => {
          const isActive = serverHeader.classList.toggle('active');
          serverContent.classList.toggle('open', isActive);
        });
        serverWrapper.append(serverHeader, serverContent);
        formContainer.appendChild(serverWrapper);
        if (reopenInvasionServerSettings) {
          serverHeader.classList.add('active');
          serverContent.classList.add('open');
          reopenInvasionServerSettings = false;
        }

        const statusText = serverContent.querySelector('.invasion-server-status');
        const addInput = serverContent.querySelector('.invasion-server-add-input');
        const addButton = serverContent.querySelector('.invasion-server-add-btn');
        const setStatus = (message, isError = false) => {
          statusText.textContent = message;
          statusText.classList.toggle('is-error', isError);
        };
        // Same rule as the API: trimmed 1~20 characters, no "|".
        const validateName = (value) => {
          const name = String(value || '').trim();
          if (!name) return { error: '서버 이름을 입력해 주세요.' };
          if (Array.from(name).length > 20) return { error: '서버 이름은 20자 이하로 입력해 주세요.' };
          if (name.includes('|')) return { error: "서버 이름에는 '|'를 쓸 수 없습니다." };
          return { name };
        };

        const runServerRequest = async (button, busyLabel, request) => {
          const originalLabel = button.textContent;
          button.disabled = true;
          button.textContent = busyLabel;
          try {
            const res = await request();
            if (res.status === 401) {
              handleAuthError();
              return false;
            }
            if (!res.ok) {
              const data = await res.json().catch(() => ({}));
              setStatus(getInvasionServerErrorMessage(data), true);
              // The list changed elsewhere (deleted, or the limit reached).
              if (['INVASION_SERVER_NOT_FOUND', 'INVASION_SERVER_LIMIT'].includes(data.errorCode)) {
                await reloadAfterInvasionServerChange();
              }
              return false;
            }
            return true;
          } catch (e) {
            console.error('Invasion server request failed', e);
            setStatus('서버 통신 오류로 처리하지 못했습니다.', true);
            return false;
          } finally {
            if (button.isConnected) {
              button.textContent = originalLabel;
              button.disabled = false;
            }
          }
        };

        serverContent.querySelectorAll('.invasion-server-item').forEach(row => {
          const slot = Number(row.dataset.slot);
          const current = invasionServers.find(server => server.slot === slot);
          const nameInput = row.querySelector('.invasion-server-name-input');
          const renameButton = row.querySelector('.invasion-server-rename-btn');
          const deleteButton = row.querySelector('.invasion-server-delete-btn');
          const syncRenameState = () => {
            renameButton.disabled = nameInput.value.trim() === current.name;
          };
          nameInput.addEventListener('input', syncRenameState);
          nameInput.addEventListener('keydown', (e) => {
            if (e.key !== 'Enter') return;
            // Keep the page-wide Enter handler from recalculating schedules.
            e.preventDefault();
            e.stopPropagation();
            if (!renameButton.disabled) renameButton.click();
          });
          renameButton.addEventListener('click', async () => {
            const { name, error } = validateName(nameInput.value);
            if (error) return setStatus(error, true);
            const ok = await runServerRequest(renameButton, '저장 중…', () => fetch(`/api/v1/invasion-servers/${slot}`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
              body: JSON.stringify({ name })
            }));
            if (!ok) return syncRenameState();
            showToast(`${slot}번 침공 서버 이름을 '${name}'(으)로 바꿨습니다.`);
            await reloadAfterInvasionServerChange();
          });
          deleteButton?.addEventListener('click', async () => {
            const confirmed = confirm(
              `'${current.name}' 침공 서버(${slot}번)를 삭제할까요?\n\n` +
              '이 서버의 현재 일정은 삭제되고, 투표 기록과 참여자는 그대로 유지됩니다.'
            );
            if (!confirmed) return;
            const ok = await runServerRequest(deleteButton, '삭제 중…', () => fetch(`/api/v1/invasion-servers/${slot}`, {
              method: 'DELETE',
              headers: { 'Authorization': `Bearer ${token}` }
            }));
            if (!ok) return;
            showToast(`'${current.name}' 침공 서버를 삭제했습니다.`);
            await reloadAfterInvasionServerChange();
          });
        });

        const syncAddState = () => {
          addButton.disabled = addInput.disabled || !addInput.value.trim();
        };
        addInput.addEventListener('input', syncAddState);
        addInput.addEventListener('keydown', (e) => {
          if (e.key !== 'Enter') return;
          e.preventDefault();
          e.stopPropagation();
          if (!addButton.disabled) addButton.click();
        });
        addButton.addEventListener('click', async () => {
          const { name, error } = validateName(addInput.value);
          if (error) return setStatus(error, true);
          const ok = await runServerRequest(addButton, '추가 중…', () => fetch('/api/v1/invasion-servers', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
            body: JSON.stringify({ name })
          }));
          if (!ok) return syncAddState();
          showToast(`'${name}' 침공 서버를 추가했습니다.`);
          await reloadAfterInvasionServerChange();
        });
      }
    }

    // renderForms runs again after the 길던 setting is saved; register the
    // layout-wide listeners only once so Enter does not submit twice.
    if (layoutListenersBound) return;
    layoutListenersBound = true;

    layout.addEventListener('input', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.classList?.contains('invasion-server-select')) {
        saveInputsToStorage();
      }
    });

    layout.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
        e.preventDefault();
        saveInputsToStorage();
        processAll();
      }
    });
  };

  const parseTimeStringToMs = (str) => {
    if (!str.trim()) return null;
    let clean = str.trim();

    if (/^\d+$/.test(clean)) {
      let dStr = clean;
      let s = 0, m = 0, h = 0;
      if (dStr.length === 4) {
        // 4 digits: MMSS
        s = parseInt(dStr.slice(-2), 10);
        m = parseInt(dStr.slice(0, -2), 10);
      } else if (dStr.length === 6) {
        // 6 digits: HHMMSS
        s = parseInt(dStr.slice(-2), 10);
        m = parseInt(dStr.slice(-4, -2), 10);
        h = parseInt(dStr.slice(0, -4), 10);
      } else {
        // Fallback (1-3, 5, etc): Minutes
        m = parseInt(dStr, 10);
      }

      if (isNaN(h) || isNaN(m) || isNaN(s)) return null;
      return (h * 3600 + m * 60 + s) * 1000;
    }

    const noSpace = clean.replace(/\s+/g, '');
    const regex = /(?:(\d+)일)?(?:(\d+)시간)?(?:(\d+)분)?(?:(\d+)초)?/;
    const match = noSpace.match(regex);

    if (match && match[0]) {
      const d = parseInt(match[1]) || 0;
      const h = parseInt(match[2]) || 0;
      const min = parseInt(match[3]) || 0;
      const s = parseInt(match[4]) || 0;

      if (d === 0 && h === 0 && min === 0 && s === 0) return null;
      return (d * 86400 + h * 3600 + min * 60 + s) * 1000;
    }

    return null;
  };

  const parseBaseTime = (str) => {
    if (!str.trim()) return null;
    const m = str.match(/(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/);
    if (!m) return null;

    const h = parseInt(m[1]);
    const min = parseInt(m[2]);
    const s = parseInt(m[3]) || 0;

    const today = getSeoulDateParts();
    return getSeoulTimestamp(today.year, today.month, today.day, h, min, s);
  };

  const injectFixedEventsInto = (schedules) => {
    const daysArr = ['일', '월', '화', '수', '목', '금', '토'];
    const nowMs = getNow().getTime();
    const nowLocalDate = getSeoulDateParts(nowMs);

    // Inject for Today and Tomorrow (24h+ rolling window)
    for (let i = 0; i <= 1; i++) {
      const targetCalendarDate = new Date(Date.UTC(nowLocalDate.year, nowLocalDate.month - 1, nowLocalDate.day + i));
      const targetDate = {
        year: targetCalendarDate.getUTCFullYear(),
        month: targetCalendarDate.getUTCMonth() + 1,
        day: targetCalendarDate.getUTCDate()
      };
      const label = daysArr[getSeoulWeekdayIndex(targetDate)];

      FIXED_EVENTS.forEach(ev => {
        if (!ev.days.includes(label)) return;

        const [h, m, s] = ev.timeStr.split(':').map(Number);
        const spawnTime = getSeoulTimestamp(targetDate.year, targetDate.month, targetDate.day, h, m, s);

        // Only add if it's in the future or within the last 30 mins
        if (spawnTime < nowMs - 30 * 60 * 1000) return;
        if (ev.effectiveAt !== null && ev.effectiveAt !== undefined && spawnTime < ev.effectiveAt) return;

        const existingIdx = schedules.findIndex(x => x.type === '고정' && x.boss === ev.boss && x.region === ev.region && x.spawnTime === spawnTime);
        if (existingIdx === -1) {
          schedules.push({
            bossDefinitionId: ev.bossDefinitionId || ev.id,
            type: ev.type,
            region: ev.region,
            boss: ev.boss,
            spawnTime,
            isFixed: true
          });
        }
      });
    }
  };

  const processAll = (specificChapterIds = null) => {
    let hasError = false;
    let newItems = [];

    const today = getSeoulDateParts();
    const tonightMs = getSeoulTimestamp(today.year, today.month, today.day, 23, 59, 59, 999);

    document.querySelectorAll('.chapter-idx').forEach(form => {
      const chapterId = form.dataset.chapterId;
      if (specificChapterIds && !specificChapterIds.includes(chapterId)) return;

      const type = form.dataset.type;
      const region = form.dataset.region;
      const serverSelect = form.querySelector('.invasion-server-select');
      const invasionServer = serverSelect ? Number(serverSelect.value) : null;

      const baseInput = form.querySelector('.base-time-input');
      baseInput.classList.remove('invalid');

      const baseTimeStr = baseInput.value;
      let baseMs = null;
      if (baseTimeStr.trim()) {
        baseMs = parseBaseTime(baseTimeStr);
        if (!baseMs) {
          baseInput.classList.add('invalid');
          hasError = true;
        }
      }

      if (!hasError) {
        if (!baseMs) baseMs = getNow().getTime();

        form.querySelectorAll('.boss-input').forEach(bInput => {
          bInput.classList.remove('invalid');
          const diffStr = bInput.value;
          if (!diffStr.trim()) return;

          const diffMs = parseTimeStringToMs(diffStr);
          if (diffMs === null) {
            bInput.classList.add('invalid');
            hasError = true;
            return;
          }

          const spawnMs = baseMs + diffMs;

          if (spawnMs <= tonightMs || type !== '침공') {
            newItems.push({
              type,
              region,
              boss: bInput.dataset.bossName,
              ...(Number.isInteger(invasionServer) && invasionServer >= 1 ? { invasionServer } : {}),
              spawnTime: spawnMs
            });
            bInput.value = '';
          } else {
            showToast(`${bInput.dataset.bossName} 보스는 오늘 23:59 이후에 젠되므로 제외되었습니다.`);
            bInput.value = '';
          }
        });
      }

      const hasRemainingInputs = Array.from(form.querySelectorAll('.boss-input')).some(i => i.value.trim() !== '');
      if (!hasRemainingInputs) {
        baseInput.value = '';
      }
    });

    if (hasError) {
      alert("빨간색으로 표시된 입력값을 확인해주세요.");
      saveInputsToStorage();
      return;
    }

    if (newItems.length > 0) {
      uploadSchedules(newItems);
    }

    saveInputsToStorage();
  };

  const formatBossNameWithBreak = (name) => {
    const chars = Array.from(String(name || ''));
    if (chars.length <= 6) return String(name || '');
    return `${chars.slice(0, 6).join('')}<wbr>${chars.slice(6).join('')}`;
  };

  const updateFilterCounts = (schedules) => {
    const now = getNow().getTime();
    const list = Array.isArray(schedules) ? schedules : [];
    const visible = [
      ...list.filter(s => s.spawnTime > now || s.type !== '고정'),
      ...list.filter(s => s.spawnTime <= now && s.type === '고정').sort((a, b) => b.spawnTime - a.spawnTime).slice(0, 1)
    ];
    document.querySelectorAll('[data-count-for]').forEach(el => {
      el.textContent = String(visible.filter(s => s.type === el.dataset.countFor).length);
    });
    document.querySelectorAll('[data-count-for-invasion-server]').forEach(el => {
      const slot = Number(el.dataset.countForInvasionServer);
      el.textContent = String(visible.filter(s => getInvasionServerSlot(s) === slot).length);
    });
  };

  const renderSchedules = (schedules) => {
    updateFilterCounts(schedules);
    const filteredSchedules = applyRenderFilters(schedules);
    scheduleContainer.innerHTML = '';
    scheduleContainer.className = viewMode === 'compact' ? 'list compact-view' : 'list';
    let lastDateStr = '';
    if (!filteredSchedules || filteredSchedules.length === 0) {
      scheduleContainer.innerHTML = `
        <div class="empty-state">
          결과가 없습니다. 보스 정보를 입력하고 전체 적용하기나 엔터 키를 눌러주세요.
        </div>
      `;
      statsContainer.innerHTML = `<div class="stat">전체 0건</div><div class="stat">본섭 0건</div><div class="stat">침공 0건</div>`;
      return;
    }

    const now = getNow().getTime();
    // Logic: Future bosses + specialized past bosses
    const futureBosses = filteredSchedules.filter(s => s.spawnTime > now);

    // Regular bosses stay until cut (Including Invasion now as per request)
    const pastRegular = filteredSchedules.filter(s => s.spawnTime <= now && s.type !== '고정');
    // Fixed bosses only show 1 past (rolling window handles the rest)
    const pastSpecial = filteredSchedules.filter(s => s.spawnTime <= now && s.type === '고정')
      .sort((a, b) => b.spawnTime - a.spawnTime)
      .slice(0, 1);

    const displayList = [...pastRegular, ...pastSpecial, ...futureBosses].sort((a, b) => a.spawnTime - b.spawnTime);

    let mainCount = 0; let invCount = 0; let fixedCount = 0; let commonCount = 0;
    let nowDividerAdded = false;

    displayList.forEach((item, index) => {
      // 지난 보스와 다가올 보스 사이에 '지금' 구분선을 둡니다.
      if (!nowDividerAdded && item.spawnTime > now) {
        nowDividerAdded = true;
        if (index > 0) {
          const divider = document.createElement('div');
          divider.className = 'now-divider';
          divider.setAttribute('role', 'separator');
          divider.innerHTML = '<span>지금</span>';
          scheduleContainer.appendChild(divider);
        }
      }

      let typeClass = item.type === '본섭' ? 'main' : 'inv';
      if (item.type === '고정') { typeClass = 'fixed'; fixedCount++; }
      else if (item.type === '공통') { typeClass = 'common'; commonCount++; }
      else if (item.type === '본섭') { mainCount++; }
      else { invCount++; }

      const isPast = item.spawnTime <= now;
      const spawnDate = getSeoulDateParts(item.spawnTime);
      const hh = String(spawnDate.hour).padStart(2, '0');
      const mm = String(spawnDate.minute).padStart(2, '0');

      const nowDay = getSeoulDateParts(now);
      const nowZero = Date.UTC(nowDay.year, nowDay.month - 1, nowDay.day);
      const spawnZero = Date.UTC(spawnDate.year, spawnDate.month - 1, spawnDate.day);
      const diffDays = Math.round((spawnZero - nowZero) / (1000 * 60 * 60 * 24));

      let timeLabel = `${hh}:${mm}`;
      if (isPast) {
        const elapsedMs = now - item.spawnTime;
        const elapsedMins = Math.floor(elapsedMs / 60000);
        const elapsedHours = Math.floor(elapsedMins / 60);
        const remMins = elapsedMins % 60;
        let elapsedStr = elapsedHours > 0 ? `${elapsedHours}시간 ${remMins}분` : `${remMins}분`;
        timeLabel = `${hh}:${mm} <span style="font-size: 11px; color: #ef4444; font-weight: 600; margin-left: 4px;">(+${elapsedStr})</span>`;
      } else if (diffDays > 0) {
        let dayText = '내일';
        if (diffDays === 2) dayText = '모레';
        else if (diffDays > 2) dayText = `${diffDays}일후`;
        timeLabel = `<span style="font-size: 12px; color: var(--muted); font-weight: 500; margin-right: 4px; vertical-align: middle;">${dayText}</span>${hh}:${mm}`;
      }

      // Date Separator for Compact View
      if (viewMode === 'compact') {
        const dateOptions = { month: '2-digit', day: '2-digit', weekday: 'long' };
        const currentDateStr = formatSeoulDate(item.spawnTime, dateOptions);
        if (currentDateStr !== lastDateStr) {
          const sep = document.createElement('div');
          sep.className = 'date-separator';
          sep.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg> ${currentDateStr}`;
          scheduleContainer.appendChild(sep);
          lastDateStr = currentDateStr;
        }
      }

      const row = document.createElement('div');
      row.className = `row schedule-row ${typeClass} ${isPast ? 'past-boss' : ''} ${viewMode === 'compact' ? 'compact' : ''}`;
      row.dataset.spawnTime = item.spawnTime;
      row.dataset.bossName = item.boss;
      row.dataset.bossType = item.type;
      const serverLabel = shouldShowInvasionServerLabel(item) ? getInvasionServerLabel(item) : '';
      if (serverLabel) {
        row.dataset.invasionServer = String(getInvasionServerSlot(item));
        row.dataset.invasionServerName = serverLabel;
      }
      row.style.animationDelay = `${Math.min(index * 0.03, 1)}s`;
      row.classList.add('animate-in');

      const isTarget = participationTargetIds.has(getBossDefinitionId(item));
      let participationHtml = '';
      if (isTarget) {
        const participationVoteKey = getParticipationVoteKey(item);
        const list = participantsMap[participationVoteKey] || [];
        const IJoined = list.includes(getActionCharacterName());
        const isParticipationClosed = participationClosedKeys.has(participationVoteKey);

        if (IJoined || !isParticipationClosed) {
          if (IJoined) {
            // Show list (Grey unified UI)
            participationHtml = `<button class="p-btn joined" data-boss="${item.boss}" style="background: #7D7468; border:none; padding: 2px 8px; border-radius: 6px; color: var(--text-light); font-size: 11px; font-weight: bold; cursor: pointer; display: flex; align-items:center;  justify-content: center; height: 22px; margin-left: 6px;">참여목록</button>`;
          } else {
            // Participation is available for the whole lifetime of the vote.
            participationHtml = `<button class="p-btn not-joined" data-boss="${item.boss}" style="background: transparent; border: 1px solid #10b981; color: #10b981; padding: 2px 8px; border-radius: 6px; font-size: 11px; font-weight: bold; cursor: pointer; display: flex; align-items:center; justify-content: center; height: 22px; margin-left: 6px;">참여</button>`;
          }
        } else {
          participationHtml = '<span style="color: var(--text-muted); font-size: 11px; font-weight: 700; margin-left: 6px;">참여마감</span>';
        }
      }

      const remainingMs = item.spawnTime - now;
      let remainingStr = '';
      if (remainingMs > 0 && remainingMs <= 59 * 60 * 1000) {
        const totalSecs = Math.floor(remainingMs / 1000);
        const mins = Math.floor(totalSecs / 60);
        const secs = totalSecs % 60;
        remainingStr = `-${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
      }

      row.innerHTML = `
        <div class="type-pill ${typeClass}">${isPast ? '지난보스' : escapeHtml(serverLabel || item.type)}</div>
        <div class="boss-area">
          <div class="boss-name" style="display:flex; align-items:center; flex-wrap: wrap;">
            ${formatBossNameWithBreak(item.boss)}
            ${item.is_mung ? '<span style="background: #a855f7; color: var(--text-light); padding: 1px 6px; border-radius: 4px; font-size: 10px; font-weight: bold; margin-left: 6px;">멍</span>' : ''}
            ${participationHtml}
          </div>
          <div class="meta">${serverLabel && (isPast || viewMode === 'compact') ? `<span class="invasion-server-chip">${escapeHtml(serverLabel)}</span>` : ''}${escapeHtml(item.region)}</div>
        </div>
        <div class="time-action-group" style="grid-column: 3 / 5; display: flex; align-items: center; justify-content: flex-end; gap: 12px;">
          ${!isPast ? `<div class="row-remaining" data-spawn-time="${item.spawnTime}">${remainingStr}</div>` : ''}
          ${!item.isFixed && canManageSchedule ? `
            <button class="cut-btn" style="background: #0ea5e9; color: var(--text-light); border: none; padding: 4px 10px; border-radius: 6px; font-weight: 600; font-size: 13px; cursor: pointer; transition: background 0.2s; flex-shrink: 0;">컷</button>
            ${isPast && item.type !== '침공' ? `<button class="mung-btn" style="background: #a855f7; color: var(--text-light); border: none; padding: 4px 10px; border-radius: 6px; font-weight: 600; font-size: 13px; cursor: pointer; transition: background 0.2s; flex-shrink: 0;">멍</button>` : ''}
          ` : ''}
          <div class="spawn-time" style="white-space: nowrap;">${timeLabel}</div>
          ${canManageSchedule ? `<button class="delete-row-btn" aria-label="삭제" style="flex-shrink: 0; margin-left: 0;">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>` : ''}
        </div>
      `;

      const cutBtn = row.querySelector('.cut-btn');
      const mungBtn = row.querySelector('.mung-btn');

      const pBtn = row.querySelector('.p-btn');
      if (pBtn) {
        pBtn.addEventListener('click', async () => {
          if (pBtn.classList.contains('joined')) {
            showParticipantModal(serverLabel ? `${item.boss} (${serverLabel})` : item.boss, participantsMap[getParticipationVoteKey(item)] || []);
          } else {
            try {
              const body = withInvasionServer({
                type: item.type,
                region: item.region,
                spawnTime: item.spawnTime
              }, item);
              const characterKey = getActionCharacterKey();
              if (characterKey) body.characterKey = characterKey;
              const response = await fetch('/api/v1/participants/' + encodeURIComponent(item.boss), {
                method: 'PUT',
                headers: {
                  'Content-Type': 'application/json',
                  'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify(body)
              });
              if (response.status === 401) return handleAuthError();
              const data = await window.odinReadResponseBody(response);
              if (!response.ok) {
                alert(window.odinErrorText(data, '참여 처리에 실패했습니다.'));
                return;
              }
              fetchSchedules(); // reload data naturally
            } catch (error) {
              alert('서버 통신 오류로 참여 처리에 실패했습니다.');
            }
          }
        });
      }

      if (cutBtn) {
        cutBtn.addEventListener('click', () => {
          if (item.type === '침공') {
            deleteScheduleOnServer(item.id);
          } else {
            cutBoss(item);
          }
        });
      }

      if (mungBtn) {
        mungBtn.addEventListener('click', async () => {
          try {
            const res = await fetch('/api/v1/schedules/mung', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
              },
              body: JSON.stringify(withInvasionServer({
                type: item.type,
                region: item.region,
                boss: item.boss,
                currentSpawnTime: item.spawnTime
              }, item))
            });
            if (res.status === 401) return handleAuthError();
            if (res.ok) {
              showToast(`${describeBoss(item)} 멍 처리 완료!`);
              fetchSchedules();
            } else {
              const data = await res.json();
              alert(data.error || '처리 실패');
            }
          } catch (err) { console.error(err); }
        });
      }

      row.querySelector('.delete-row-btn')?.addEventListener('click', () => {
        if (item.isFixed) {
          alert('고정 이벤트는 삭제할 수 없습니다.');
          return;
        }
        deleteScheduleOnServer(item.id);
      });

      scheduleContainer.appendChild(row);

      // Gap for rest time
      if (index < displayList.length - 1) {
        const nextItem = displayList[index + 1];
        const gapMs = nextItem.spawnTime - item.spawnTime;
        if (gapMs >= 30 * 60 * 1000) {
          const gapMins = Math.floor(gapMs / 60000);
          const gapHours = Math.floor(gapMins / 60);
          const remMins = gapMins % 60;
          let gapStr = (gapHours > 0 ? `${gapHours}시간 ` : '') + (remMins > 0 || gapHours === 0 ? `${remMins}분` : '');

          const breakRow = document.createElement('div');
          breakRow.className = 'break-row';
          breakRow.innerHTML = `
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M18 8h1a4 4 0 0 1 0 8h-1M2 8h16v9a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8z M6 1v3M10 1v3M14 1v3"/>
            </svg>
            휴식 시간 (${gapStr.trim()})
          `;
          scheduleContainer.appendChild(breakRow);
        }
      }
    });

    statsContainer.innerHTML = `
      <div class="stat">공유된 목록 ${displayList.length}건</div>
      <div class="stat">본섭 ${mainCount}</div>
      <div class="stat">침공 ${invCount}</div>
    `;
  };



  applyAllBtn.addEventListener('click', () => {
    processAll();
  });

  const clearBtn = document.getElementById('clear-btn');
  const refreshBtn = document.getElementById('refresh-btn');

  if (clearBtn) {
    if (myRole === 'MASTER' || myRole === 'ADMIN') {
      clearBtn.addEventListener('click', clearServerSchedules);
    } else {
      clearBtn.style.display = 'none';
    }
  }
  if (refreshBtn) refreshBtn.addEventListener('click', fetchSchedules);

  // Participant Modal Logic
  window.showParticipantModal = function (boss, list) {
    document.getElementById('participantModalTitle').innerText = boss + ' 참여 목록';
    document.getElementById('participantCount').innerText = `총 ${list.length}명`;
    const c = document.getElementById('participantListContainer');
    c.innerHTML = list.map(n => `<div style="padding: 10px; background: rgba(255,255,255,0.03); border-radius: 8px;">${n}</div>`).join('');
    if (list.length === 0) c.innerHTML = `<div style="text-align:center; color:var(--text-muted); padding: 20px;">참여자가 없습니다.</div>`;
    document.getElementById('participantModal').style.display = 'flex';
  };

  const fetchSettings = async () => {
    if (isDeputyAccount) return;
    try {
      const res = await fetch('/api/v1/guild/settings', {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const settings = await res.json();
      if (settings.guild_name) {
        // We only update the browser tab title, as requested to remove from the page header
        document.title = `${settings.guild_name} 보스 스케줄`;
      }
    } catch (e) { }
  };

  // --- Init ---
  window.odinDeputyReady.then(() => {
    if (isDeputyAccount && !window.odinEnsureActionCharacter()) {
      scheduleContainer.innerHTML = '<div class="empty-state">대신할 캐릭터를 선택하면 보스 스케줄을 조회할 수 있습니다.</div>';
      return;
    }
    fetchSettings();
    Promise.all([fetchCustomBosses(), fetchInvasionServers()]).then(() => {
      renderInvasionServerFilters();
      fetchSchedules().then(() => {
        if (!isDeputyAccount) renderForms();
      });
    });

    // Polling every 30 seconds. The server list is refreshed too so labels and
    // filters follow changes made by another admin; the input forms are left
    // alone so typing is not interrupted.
    setInterval(async () => {
      if (isDeputyAccount && !getActionCharacter()) return;
      const previousServers = JSON.stringify(invasionServers);
      await fetchInvasionServers();
      if (JSON.stringify(invasionServers) !== previousServers) renderInvasionServerFilters();
      fetchSchedules();
    }, 30000);
  });
});
