/* AI 비서실 — 프런트엔드 (의존성 없음)
 *
 * 보안 원칙
 *  - 세션 토큰은 sessionStorage 에만 둔다. (localStorage 사용 금지)
 *  - 서버가 401 을 주면 sessionStorage 를 비우고 로그인 화면으로 돌아간다.
 *  - 여기에는 비밀값이 없다. config.js 의 공개 값(클라이언트 ID/릴레이 주소)만 쓴다.
 */
(function () {
  'use strict';

  var CONFIG = window.AI_OFFICE_CONFIG || {};
  var RELAY = String(CONFIG.RELAY_BASE_URL || '').replace(/\/+$/, '');
  var CLIENT_ID = String(CONFIG.GOOGLE_CLIENT_ID || '');

  var KEY = {
    token: 'ai_office.token',
    email: 'ai_office.email',
    mode: 'ai_office.roomMode',
    turns: 'ai_office.roomTurns',
    clearedAt: 'ai_office.roomClearedAt'
  };

  var OFFICE_POLL_MS = 25000; // 비서실 지시 답변 확인 주기
  var ROOM_POLL_MS = 28000;   // 에이전트 채팅방 동기화 주기

  var SPEAKERS = {
    web: { name: '나', avatar: '🙋', bubble: 'is-user' },
    pickle: { name: '피클 AI', avatar: '🥒', bubble: 'is-pickle' },
    'agent-room': { name: '메타 뮤즈', avatar: '🧠', bubble: 'is-muse' }
  };

  var state = {
    tab: 'office',
    booted: false,
    office: {
      target: 'agent-room',
      threads: new Map(),
      timer: null,
      sending: false
    },
    room: {
      items: [],
      timer: null,
      sending: false,
      mode: 'once',
      turns: 4,
      clearedAt: 0,
      lastSync: null,
      lastError: null
    }
  };

  // ------------------------------------------------------------------ //
  // DOM
  // ------------------------------------------------------------------ //

  var $ = function (id) { return document.getElementById(id); };

  var dom = {};

  function cacheDom() {
    dom.gate = $('gate');
    dom.app = $('app');
    dom.gsiSlot = $('gsi-slot');
    dom.gateHint = $('gate-hint');
    dom.configWarning = $('config-warning');
    dom.accountEmail = $('account-email');
    dom.logout = $('logout-btn');
    dom.tabs = Array.prototype.slice.call(document.querySelectorAll('.tab'));
    dom.panelOffice = $('panel-office');
    dom.panelRoom = $('panel-room');
    dom.officeList = $('office-list');
    dom.officeEmpty = $('office-empty');
    dom.officeForm = $('office-form');
    dom.officeInput = $('office-input');
    dom.officeHelper = $('office-helper');
    dom.targetGroup = $('target-group');
    dom.roomList = $('room-list');
    dom.roomEmpty = $('room-empty');
    dom.roomForm = $('room-form');
    dom.roomInput = $('room-input');
    dom.roomHelper = $('room-helper');
    dom.roomStatus = $('room-status');
    dom.roomStatusText = $('room-status-text');
    dom.roomCollapse = $('room-collapse');
    dom.roomRestore = $('room-restore');
    dom.modeGroup = $('mode-group');
    dom.turnsGroup = $('turns-group');
    dom.toast = $('toast');
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    var options = attrs || {};
    Object.keys(options).forEach(function (key) {
      var value = options[key];
      if (value === null || value === undefined || value === false) return;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'html') node.innerHTML = value;
      else if (key.slice(0, 2) === 'on' && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else node.setAttribute(key, value === true ? '' : value);
    });
    for (var i = 2; i < arguments.length; i += 1) {
      appendChild(node, arguments[i]);
    }
    return node;
  }

  function appendChild(node, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(function (item) { appendChild(node, item); });
      return;
    }
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }

  // ------------------------------------------------------------------ //
  // 유틸
  // ------------------------------------------------------------------ //

  function toast(message, isError) {
    if (!dom.toast) return;
    dom.toast.textContent = message;
    dom.toast.classList.toggle('is-error', !!isError);
    dom.toast.classList.add('is-on');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { dom.toast.classList.remove('is-on'); }, 2400);
  }

  function hhmm(value) {
    if (!value) return '';
    var date = new Date(value);
    if (isNaN(date.getTime())) return '';
    var h = date.getHours();
    var m = date.getMinutes();
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }

  function speaker(source) {
    return SPEAKERS[source] || { name: source, avatar: '💬', bubble: 'is-muse' };
  }

  function shortName(source) {
    if (source === 'pickle') return '피클 AI';
    if (source === 'agent-room') return '메타 뮤즈';
    return '나';
  }

  function safeStorageGet(key, fallback) {
    try {
      var value = window.sessionStorage.getItem(key);
      return value === null ? fallback : value;
    } catch (err) {
      return fallback;
    }
  }

  function safeStorageSet(key, value) {
    try { window.sessionStorage.setItem(key, value); } catch (err) { /* 무시 */ }
  }

  function clearSession() {
    try {
      Object.keys(KEY).forEach(function (name) {
        window.sessionStorage.removeItem(KEY[name]);
      });
    } catch (err) { /* 무시 */ }
  }

  function isConfigReady() {
    return (
      RELAY &&
      RELAY.indexOf('YOUR-RELAY') === -1 &&
      CLIENT_ID &&
      CLIENT_ID.indexOf('YOUR_GOOGLE_CLIENT_ID') === -1
    );
  }

  // ------------------------------------------------------------------ //
  // API
  // ------------------------------------------------------------------ //

  function ApiError(status, message) {
    this.status = status;
    this.message = message;
  }

  function api(path, options) {
    var opts = options || {};
    var method = opts.method || 'GET';
    var headers = { Accept: 'application/json' };
    var body;
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }
    var token = safeStorageGet(KEY.token, '');
    if (opts.auth !== false && token) headers.Authorization = 'Bearer ' + token;

    return fetch(RELAY + path, { method: method, headers: headers, body: body }).then(
      function (response) {
        if (response.status === 401) {
          // 만료/무효 토큰 → 세션 정리 후 로그인 화면
          handleUnauthorized();
          throw new ApiError(401, '세션이 만료되었습니다.');
        }
        return response
          .text()
          .then(function (text) {
            var data = null;
            if (text) {
              try { data = JSON.parse(text); } catch (err) { data = null; }
            }
            if (!response.ok) {
              var detail = data && (data.detail || data.message);
              if (Array.isArray(detail)) detail = detail.map(function (d) { return d.msg || ''; }).join(', ');
              throw new ApiError(response.status, detail || '요청 실패 (' + response.status + ')');
            }
            return data || {};
          });
      },
      function () {
        throw new ApiError(0, '서버에 연결할 수 없습니다.');
      }
    );
  }

  // ------------------------------------------------------------------ //
  // 인증
  // ------------------------------------------------------------------ //

  function handleUnauthorized() {
    stopPolling();
    clearSession();
    state.booted = false;
    state.office.threads.clear();
    state.room.items = [];
    showGate('세션이 만료되었습니다. 다시 로그인해 주세요.');
  }

  function showGate(message) {
    dom.app.hidden = true;
    dom.gate.hidden = false;
    if (message) dom.gateHint.textContent = message;
  }

  function showApp() {
    dom.gate.hidden = true;
    dom.app.hidden = false;
  }

  function showConfigWarning(message) {
    if (!dom.configWarning) return;
    dom.configWarning.textContent = message;
    dom.configWarning.hidden = false;
  }

  function renderConfigWarning() {
    if (isConfigReady()) return;
    var missing = [];
    if (!RELAY || RELAY.indexOf('YOUR-RELAY') !== -1) missing.push('RELAY_BASE_URL');
    if (!CLIENT_ID || CLIENT_ID.indexOf('YOUR_GOOGLE_CLIENT_ID') !== -1) missing.push('GOOGLE_CLIENT_ID');
    var box = el('span', {}, 'config.js 의 ');
    missing.forEach(function (name, index) {
      if (index > 0) box.append(', ');
      box.append(el('code', { text: name }));
    });
    box.append(' 값을 채운 뒤 새로고침하세요.');
    dom.configWarning.textContent = '';
    dom.configWarning.append(box);
    dom.configWarning.hidden = false;
  }

  function onCredential(response) {
    if (!response || !response.credential) {
      toast('구글 로그인 정보를 받지 못했습니다.', true);
      return;
    }
    dom.gateHint.textContent = '확인 중…';
    api('/api/auth/google', { method: 'POST', body: { credential: response.credential }, auth: false })
      .then(function (data) {
        var token = data.access_token || data.token;
        if (!token) throw new ApiError(0, '토큰을 받지 못했습니다.');
        safeStorageSet(KEY.token, token);
        safeStorageSet(KEY.email, data.email || '');
        state.booted = false;
        startApp();
      })
      .catch(function (err) {
        dom.gateHint.textContent = '로그인에 실패했습니다.';
        toast(err.message || '로그인 실패', true);
      });
  }

  function initGoogle() {
    if (!isConfigReady()) {
      dom.gateHint.textContent = '설정이 필요합니다.';
      dom.gsiSlot.textContent = '';
      return;
    }
    var attempts = 0;
    (function waitForGsi() {
      if (window.google && window.google.accounts && window.google.accounts.id) {
        try {
          window.google.accounts.id.initialize({
            client_id: CLIENT_ID,
            callback: onCredential,
            auto_select: false,
            ux_mode: 'popup'
          });
          window.google.accounts.id.renderButton(dom.gsiSlot, {
            type: 'standard',
            theme: 'outline',
            size: 'large',
            text: 'signin_with',
            shape: 'pill',
            locale: 'ko',
            width: 280
          });
        } catch (err) {
          showConfigWarning('구글 로그인 초기화에 실패했습니다. 클라이언트 ID 와 승인된 JavaScript 원본을 확인하세요.');
        }
        return;
      }
      attempts += 1;
      if (attempts > 40) {
        dom.gateHint.textContent = '구글 로그인 스크립트를 불러오지 못했습니다. 네트워크를 확인하세요.';
        return;
      }
      setTimeout(waitForGsi, 250);
    })();
  }

  function logout() {
    stopPolling();
    clearSession();
    state.booted = false;
    state.office.threads.clear();
    state.room.items = [];
    try {
      if (window.google && window.google.accounts && window.google.accounts.id) {
        window.google.accounts.id.disableAutoSelect();
      }
    } catch (err) { /* 무시 */ }
    showGate('허용된 구글 계정으로 로그인하세요.');
  }

  // ------------------------------------------------------------------ //
  // 탭
  // ------------------------------------------------------------------ //

  function switchTab(tab) {
    state.tab = tab;
    dom.tabs.forEach(function (button) {
      var active = button.getAttribute('data-tab') === tab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    dom.panelOffice.hidden = tab !== 'office';
    dom.panelRoom.hidden = tab !== 'room';
    dom.panelOffice.classList.toggle('is-active', tab === 'office');
    dom.panelRoom.classList.toggle('is-active', tab === 'room');

    if (tab === 'office') {
      stopRoomPolling();
      pollOffice();
      startOfficePolling();
    } else {
      stopOfficePolling();
      pollRoom();
      startRoomPolling();
    }
  }

  // ------------------------------------------------------------------ //
  // 비서실 지시
  // ------------------------------------------------------------------ //

  function startOfficePolling() {
    stopOfficePolling();
    state.office.timer = setInterval(pollOffice, OFFICE_POLL_MS);
  }

  function stopOfficePolling() {
    if (state.office.timer) {
      clearInterval(state.office.timer);
      state.office.timer = null;
    }
  }

  function startRoomPolling() {
    stopRoomPolling();
    state.room.timer = setInterval(pollRoom, ROOM_POLL_MS);
  }

  function stopRoomPolling() {
    if (state.room.timer) {
      clearInterval(state.room.timer);
      state.room.timer = null;
    }
  }

  function stopPolling() {
    stopOfficePolling();
    stopRoomPolling();
  }

  function mergeThread(item) {
    if (!item || !item.id) return;
    state.office.threads.set(item.id, item);
  }

  function pollOffice() {
    return api('/api/muse-chat/replies?unacked=true&limit=100')
      .then(function (data) {
        var items = (data && data.items) || [];
        if (!items.length) return;
        items.forEach(mergeThread);
        renderOffice();
        var ids = items.map(function (item) { return item.id; });
        // 화면에 표시한 즉시 확인 처리
        return api('/api/muse-chat/ack', { method: 'POST', body: { ids: ids } })
          .then(function () {
            items.forEach(function (item) { item.acked = true; });
            toast('새 답변 ' + items.length + '건');
            renderOffice();
          })
          .catch(function () { /* 확인 실패는 다음 주기에 재시도 */ });
      })
      .catch(function (err) {
        if (err && err.status === 401) return;
        if (err && err.status !== 0) toast(err.message, true);
      });
  }

  function renderOffice() {
    var items = Array.from(state.office.threads.values()).sort(function (a, b) {
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });

    dom.officeList.textContent = '';
    if (!items.length) {
      dom.officeList.append(
        el('p', { class: 'empty' },
          '아직 보낸 지시가 없습니다.', el('br'),
          '아래에 지시를 적어 보내면 답변이 여기에 쌓입니다.')
      );
      return;
    }

    items.forEach(function (item) {
      var isMuse = item.source === 'agent-room';
      var head = el('div', { class: 'thread-head' },
        el('span', {},
          el('span', { class: 'thread-target', text: '→ ' + shortName(item.source) }),
          ' · ' + hhmm(item.created_at)
        )
      );
      var node = el('article', { class: 'thread' }, head, el('p', { class: 'thread-asked', text: item.message }));
      if (item.reply) {
        node.append(
          el('div', { class: 'thread-reply' + (isMuse ? ' is-muse' : '') }, item.reply),
          el('div', { class: 'thread-head' },
            el('span', {}, shortName(item.source) + ' 답변 · ' + hhmm(item.replied_at))
          )
        );
      } else {
        node.append(
          el('span', { class: 'thread-waiting' },
            el('span', { class: 'dots', html: '<i></i><i></i><i></i>' }),
            '답변을 기다리는 중')
        );
      }
      dom.officeList.append(node);
    });
  }

  function sendOffice(event) {
    if (event) event.preventDefault();
    if (state.office.sending) return;
    var text = (dom.officeInput.value || '').trim();
    if (!text) {
      dom.officeInput.focus();
      return;
    }
    if (!state.office.target) {
      toast('받을 대상을 골라 주세요.', true);
      return;
    }
    state.office.sending = true;
    setSendDisabled(dom.officeForm, true);

    api('/api/muse-chat/send', {
      method: 'POST',
      body: { message: text, source: state.office.target, meeting_turns: 1 }
    })
      .then(function (item) {
        mergeThread(item);
        dom.officeInput.value = '';
        autosize(dom.officeInput);
        renderOffice();
        scrollOfficeToEnd();
        toast(shortName(item.source) + '에게 보냈습니다.');
        // 방금 보낸 지시의 답변을 조금 더 일찍 확인
        setTimeout(pollOffice, 1500);
      })
      .catch(function (err) {
        if (err && err.status === 401) return;
        toast(err.message || '전송 실패', true);
      })
      .then(function () {
        state.office.sending = false;
        setSendDisabled(dom.officeForm, false);
        dom.officeInput.focus();
      });
  }

  function scrollOfficeToEnd() {
    dom.officeList.scrollTop = dom.officeList.scrollHeight;
  }

  // ------------------------------------------------------------------ //
  // 에이전트 채팅방
  // ------------------------------------------------------------------ //

  function pollRoom() {
    return api('/api/agent-chat/feed?limit=100')
      .then(function (data) {
        state.room.items = (data && data.items) || [];
        state.room.lastSync = new Date();
        state.room.lastError = null;
        renderRoom();
      })
      .catch(function (err) {
        if (err && err.status === 401) return;
        state.room.lastError = err;
        renderRoomStatus();
        if (err && err.status !== 0) toast(err.message, true);
      });
  }

  /** 회의 1턴이면 주제만, 이후 턴이면 서버 접두사를 걷어낸 본문 */
  function meetingBody(item) {
    if (item.topic) return item.topic;
    var raw = String(item.message || '');
    var stripped = raw.replace(/^\[자동 회의\s*\d+\s*\/\s*\d+\][^\n]*\n?/, '').trim();
    return stripped || raw;
  }

  function meetingChip(turn, total) {
    if (!turn || !total) return null;
    return el('span', { class: 'chip-meeting', text: '회의 ' + turn + '/' + total });
  }

  function isHiddenByCollapse(item) {
    if (!state.room.clearedAt) return false;
    var cleared = state.room.clearedAt;
    var created = Date.parse(item.created_at || '') || 0;
    var replied = Date.parse(item.replied_at || '') || 0;
    return created <= cleared && replied <= cleared;
  }

  function renderRoom() {
    var items = state.room.items.slice().sort(function (a, b) {
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });

    var nearBottom =
      dom.roomList.scrollHeight - dom.roomList.scrollTop - dom.roomList.clientHeight < 90;

    var hiddenCount = 0;
    var frag = document.createDocumentFragment();

    items.forEach(function (item) {
      var hidden = isHiddenByCollapse(item);
      if (hidden) hiddenCount += 1;
      if (hidden) return;

      var meeting = !!item.meeting_id;
      var turn = meeting ? item.turn_index || 1 : null;
      var total = meeting ? item.max_turns || 1 : null;
      var target = speaker(item.source);

      if (meeting && turn >= 2) {
        // 2턴 이후 릴레이 메시지는 중앙 배지 한 줄로 접는다
        frag.append(relayBadge(item, target, turn, total));
      } else {
        frag.append(userBubble(item, meeting ? meetingBody(item) : item.message, target, turn, total, meeting));
      }

      if (item.reply) {
        frag.append(agentBubble(item, target, turn, total));
      } else if (turn && turn >= 1) {
        frag.append(pendingRow(target));
      }
    });

    dom.roomList.textContent = '';

    if (hiddenCount > 0) {
      dom.roomList.append(
        el('div', { class: 'collapsed-note', text: '정리된 메시지 ' + hiddenCount + '개 · 되돌리기로 복원' })
      );
    }

    if (!items.length) {
      dom.roomList.append(
        el('p', { class: 'empty chat-empty' },
          '아직 대화가 없습니다.', el('br'),
          '아래에서 💬 1회 질문 또는 🤝 자동 회의를 골라 시작해 보세요.')
      );
    } else if (!frag.childNodes.length && hiddenCount > 0) {
      dom.roomList.append(
        el('p', { class: 'empty chat-empty' }, '모두 정리되었습니다. 새 소식이 오면 여기에 나타납니다.')
      );
    } else {
      dom.roomList.append(frag);
    }

    renderRoomStatus();
    updateCollapseButtons(hiddenCount);

    if (nearBottom) {
      dom.roomList.scrollTop = dom.roomList.scrollHeight;
    }
  }

  function userBubble(item, text, target, turn, total, meeting) {
    var meta = el('div', { class: 'msg-meta' },
      el('span', { class: 'msg-name', text: '나' }),
      meetingChip(turn, total),
      meeting ? null : el('span', { class: 'msg-routing', text: '→ ' + target.name })
    );
    return el('div', { class: 'msg is-right' },
      el('div', { class: 'msg-col' },
        meta,
        el('div', { class: 'bubble is-user', text: text }),
        el('span', { class: 'msg-time', text: hhmm(item.created_at) })
      )
    );
  }

  function agentBubble(item, target, turn, total) {
    return el('div', { class: 'msg is-left' },
      el('div', { class: 'avatar', text: target.avatar }),
      el('div', { class: 'msg-col' },
        el('div', { class: 'msg-meta' },
          el('span', { class: 'msg-name', text: target.name }),
          meetingChip(turn, total)
        ),
        el('div', { class: 'bubble ' + target.bubble, text: item.reply }),
        el('span', { class: 'msg-time', text: hhmm(item.replied_at) })
      )
    );
  }

  function pendingRow(target) {
    return el('div', { class: 'msg is-left' },
      el('div', { class: 'avatar', text: target.avatar }),
      el('div', { class: 'msg-col' },
        el('span', { class: 'msg-pending' },
          el('span', { class: 'dots', html: '<i></i><i></i><i></i>' }),
          target.name + ' 답변 대기 중'
        )
      )
    );
  }

  function relayBadge(item, target, turn, total) {
    var done = item.status === 'done';
    return el('div', { class: 'relay' + (done ? ' is-done' : '') },
      el('span', { class: 'relay-ico', text: '🤝' }),
      el('span', { class: 'relay-text' },
        '회의 ',
        el('b', { class: 'relay-num', text: turn + '/' + total }),
        ' · ' + target.name + (done ? ' 답변 도착' : '에게 전달 중')
      )
    );
  }

  function renderRoomStatus() {
    var waiting = state.room.items.some(function (item) {
      return item.status === 'pending' && !!item.meeting_id && !isHiddenByCollapse(item);
    });
    dom.roomStatus.classList.toggle('is-waiting', waiting);
    dom.roomStatus.classList.toggle('is-live', !waiting && !state.room.lastError);

    if (state.room.lastError) {
      dom.roomStatusText.textContent =
        state.room.lastError.status === 0 ? '연결이 끊겼습니다 · 재시도 중' : '동기화 오류 · 재시도 중';
      return;
    }
    if (waiting) {
      dom.roomStatusText.textContent = '다음 답변을 기다려요';
      return;
    }
    dom.roomStatusText.textContent = state.room.lastSync
      ? '동기화됨 ' + hhmm(state.room.lastSync.toISOString())
      : '동기화 준비 중';
  }

  function updateCollapseButtons(hiddenCount) {
    var active = !!state.room.clearedAt;
    dom.roomCollapse.hidden = active;
    dom.roomRestore.hidden = !active;
    dom.roomRestore.textContent = '되돌리기' + (hiddenCount ? ' (' + hiddenCount + ')' : '');
  }

  function collapseRoom() {
    // 화면에서만 정리한다(서버 상태는 그대로).
    state.room.clearedAt = Date.now();
    safeStorageSet(KEY.clearedAt, String(state.room.clearedAt));
    renderRoom();
    toast('화면에서 정리했습니다. 서버 기록은 그대로입니다.');
  }

  function restoreRoom() {
    state.room.clearedAt = 0;
    try { window.sessionStorage.removeItem(KEY.clearedAt); } catch (err) { /* 무시 */ }
    renderRoom();
    toast('정리한 메시지를 되돌렸습니다.');
  }

  function sendRoom(event) {
    if (event) event.preventDefault();
    if (state.room.sending) return;
    var text = (dom.roomInput.value || '').trim();
    if (!text) {
      dom.roomInput.focus();
      return;
    }

    var meeting = state.room.mode === 'meeting';
    var payload = meeting
      ? { message: text, source: 'web', meeting_turns: state.room.turns }
      : { message: text, source: 'pickle', meeting_turns: 1 };

    state.room.sending = true;
    setSendDisabled(dom.roomForm, true);

    api('/api/muse-chat/send', { method: 'POST', body: payload })
      .then(function (item) {
        dom.roomInput.value = '';
        autosize(dom.roomInput);
        state.room.items.push(item);
        renderRoom();
        dom.roomList.scrollTop = dom.roomList.scrollHeight;
        toast(meeting ? item.max_turns + '턴 회의를 시작했습니다.' : '피클 AI에게 보냈습니다.');
        setTimeout(pollRoom, 1200);
      })
      .catch(function (err) {
        if (err && err.status === 401) return;
        toast(err.message || '전송 실패', true);
      })
      .then(function () {
        state.room.sending = false;
        setSendDisabled(dom.roomForm, false);
        dom.roomInput.focus();
      });
  }

  // ------------------------------------------------------------------ //
  // 입력 편의
  // ------------------------------------------------------------------ //

  function setSendDisabled(form, disabled) {
    var button = form.querySelector('.send-btn');
    if (button) button.disabled = !!disabled;
  }

  function autosize(textarea) {
    textarea.style.height = 'auto';
    var next = Math.min(textarea.scrollHeight, 108);
    textarea.style.height = next + 'px';
  }

  function bindEnterToSend(textarea, handler) {
    textarea.addEventListener('input', function () { autosize(textarea); });
    textarea.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        handler();
      }
    });
  }

  // ------------------------------------------------------------------ //
  // 채팅방 모드/턴 수 (sessionStorage 유지)
  // ------------------------------------------------------------------ //

  var MODE_HELP = {
    once: function () { return '피클 AI에게 한 번 묻습니다. 답변은 이 채팅방에 표시됩니다.'; },
    meeting: function () { return ''; }
  };

  function meetingFlow(turns) {
    var sequence = [];
    var source = 'agent-room';
    for (var i = 0; i < turns; i += 1) {
      sequence.push(source === 'agent-room' ? '메타 뮤즈' : '피클 AI');
      source = source === 'agent-room' ? 'pickle' : 'agent-room';
    }
    return sequence.join(' → ');
  }

  function applyRoomPrefs() {
    var mode = safeStorageGet(KEY.mode, 'once');
    var turns = parseInt(safeStorageGet(KEY.turns, '4'), 10);
    if (mode !== 'meeting' && mode !== 'once') mode = 'once';
    if (![4, 6, 8].some(function (value) { return value === turns; })) turns = 4;
    state.room.mode = mode;
    state.room.turns = turns;

    var cleared = parseInt(safeStorageGet(KEY.clearedAt, '0'), 10);
    state.room.clearedAt = isNaN(cleared) ? 0 : cleared;

    syncModeUi();
    syncTurnsUi();
    updateHelperAndPlaceholder();
  }

  function syncModeUi() {
    Array.prototype.forEach.call(dom.modeGroup.querySelectorAll('.seg'), function (button) {
      var active = button.getAttribute('data-mode') === state.room.mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    dom.turnsGroup.hidden = state.room.mode !== 'meeting';
  }

  function syncTurnsUi() {
    Array.prototype.forEach.call(dom.turnsGroup.querySelectorAll('.pill'), function (button) {
      var active = Number(button.getAttribute('data-turns')) === state.room.turns;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
  }

  function updateHelperAndPlaceholder() {
    if (state.room.mode === 'meeting') {
      dom.roomHelper.textContent =
        state.room.turns + '턴 회의 · ' + meetingFlow(state.room.turns);
      dom.roomInput.placeholder = '회의 주제를 적어 주세요 (' + state.room.turns + '턴)';
    } else {
      dom.roomHelper.textContent = MODE_HELP.once();
      dom.roomInput.placeholder = '피클 AI에게 물어보기';
    }
  }

  function setMode(mode) {
    state.room.mode = mode;
    safeStorageSet(KEY.mode, mode);
    syncModeUi();
    updateHelperAndPlaceholder();
  }

  function setTurns(turns) {
    state.room.turns = turns;
    safeStorageSet(KEY.turns, String(turns));
    syncTurnsUi();
    updateHelperAndPlaceholder();
  }

  // ------------------------------------------------------------------ //
  // 이벤트 연결
  // ------------------------------------------------------------------ //

  function bindEvents() {
    dom.tabs.forEach(function (button) {
      button.addEventListener('click', function () {
        switchTab(button.getAttribute('data-tab'));
      });
    });

    dom.logout.addEventListener('click', logout);

    dom.targetGroup.addEventListener('click', function (event) {
      var button = event.target.closest('.pill');
      if (!button) return;
      state.office.target = button.getAttribute('data-target');
      Array.prototype.forEach.call(dom.targetGroup.querySelectorAll('.pill'), function (pill) {
        var active = pill === button;
        pill.classList.toggle('is-active', active);
        pill.setAttribute('aria-checked', active ? 'true' : 'false');
      });
      dom.officeInput.placeholder =
        (state.office.target === 'pickle' ? '피클 AI' : '메타 뮤즈') + '에게 한 번 묻습니다';
      dom.officeInput.focus();
    });

    dom.officeForm.addEventListener('submit', sendOffice);
    bindEnterToSend(dom.officeInput, function () { sendOffice(); });

    dom.roomForm.addEventListener('submit', sendRoom);
    bindEnterToSend(dom.roomInput, function () { sendRoom(); });

    dom.modeGroup.addEventListener('click', function (event) {
      var button = event.target.closest('.seg');
      if (!button) return;
      setMode(button.getAttribute('data-mode'));
    });

    dom.turnsGroup.addEventListener('click', function (event) {
      var button = event.target.closest('.pill');
      if (!button) return;
      setTurns(Number(button.getAttribute('data-turns')));
    });

    dom.roomCollapse.addEventListener('click', collapseRoom);
    dom.roomRestore.addEventListener('click', restoreRoom);

    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState !== 'visible' || !state.booted) return;
      if (state.tab === 'office') pollOffice();
      else pollRoom();
    });
  }

  // ------------------------------------------------------------------ //
  // 시작
  // ------------------------------------------------------------------ //

  function startApp() {
    if (state.booted) return;
    state.booted = true;
    showApp();
    dom.accountEmail.textContent = safeStorageGet(KEY.email, '');
    dom.accountEmail.title = safeStorageGet(KEY.email, '');
    applyRoomPrefs();
    renderOffice();
    renderRoom();
    switchTab(state.tab || 'office');
  }

  function init() {
    cacheDom();
    bindEvents();
    renderConfigWarning();

    var token = safeStorageGet(KEY.token, '');
    if (token) {
      startApp();
    } else {
      showGate('허용된 구글 계정으로 로그인하세요.');
      initGoogle();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // 테스트/디버깅용 최소 노출
  window.AIOffice = {
    state: state,
    renderRoom: renderRoom,
    renderOffice: renderOffice,
    meetingBody: meetingBody,
    meetingFlow: meetingFlow
  };
})();
