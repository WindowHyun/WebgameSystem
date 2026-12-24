/**
 * [요청] 보스 키 - 마우스 우클릭 한 번으로 화면 전체를 업무 화면처럼 보이는 그림으로 덮는다.
 *
 * 업무 중에 하는 게임이라 누가 다가오면 바로 가릴 수 있어야 한다. 덮는 그림은 매번
 * 무작위로 고르고(PC는 PC 쇼핑몰 화면, 세로로 든 폰은 모바일 쇼핑몰 화면), 브라우저 탭 제목도
 * 그 그림에 맞게 바꾼다("인디언 포커"가 탭에 그대로 보이면 소용없다). 다시 우클릭하거나 Esc를 누르면 원래 화면으로 돌아온다.
 * 폰(우클릭도 Esc도 없다)에서는 가린 그림을 손가락으로 한 번 누르면 돌아온다.
 *
 * 다른 우클릭 기능과의 관계:
 *   - 카드 게임의 참가자 우클릭(기부 창)은 양보한다. 기부 창은 왼쪽 클릭으로도 열린다.
 *   - 라이어 게임의 참가자 목록 우클릭(강퇴 메뉴)은 남겨 둔다. 데스크톱에서는 그게 강퇴
 *     메뉴를 여는 유일한 방법이다. 남길 자리는 마크업에 data-keep-contextmenu="선택자"로
 *     표시한다.
 *   - 폰의 길게 누르기도 contextmenu로 오지만, 폰에는 우클릭이 없으니 원래 동작을 둔다.
 *
 * [요청] 폰에서는 두 손가락(두 엄지)을 함께 대고 1.5초 누르고 있으면 우클릭과 똑같이 가린다(한 번 더
 * 하면 돌아온다). 짧게 톡 치거나 두 엄지가 잠깐 겹친 것으로는 바뀌지 않는다 - 빠르게 번갈아 누르다
 * 모두의 화면이 가려지는 일이 있었다. 두 손가락 확대·스크롤, 세 손가락, 오래 대고 있던 엄지에
 * 나중에 닿은 손가락과도 구분한다.
 *
 * 모든 페이지(포털·라이어·포커·블랙잭·더 마인드)가 이 파일 하나를 같이 쓴다.
 *
 * [요청] 한 명이 가리면 접속한 모든 사람의 화면도 같이 가린다 - 누가 어디서 누르든
 * 무조건(포털·게임 참가 전·입력칸 위 포함). 예외는 위의 두 가지뿐이다(라이어 참가자 목록의
 * 강퇴 메뉴, 폰 길게 누르기). 내가 우클릭(폰은 두 손가락 1.5초 누르기)으로 가리면
 * 'boss-cover' 이벤트를 쏘고, 각 페이지가 자기 연결로 서버에 알린다. 서버가 {type:'cover'}를
 * 보내오면 페이지가 window.bossCover.show()를 부른다. 돌아오는 것은 각자 한다.
 *
 * [요청] 가려진 동안은 제한시간도 멈춘다. 가리거나 돌아올 때마다(남이 가린 경우도)
 * 'boss-cover-state' 이벤트를 쏘고, 각 페이지가 서버에 {type:'coverState'}로 알린다.
 */
(function () {
  'use strict';
  // PC로 본 쇼핑몰 화면(가로로 긴 캡처).
  var WIDE_COVERS = [
    { src: 'cover-1.webp', title: '올리브영 온라인몰' },
    { src: 'cover-2.webp', title: '[1등미백앰플]메디큐브 PDRN 핑크 펩타이드 앰플 | 올리브영' },
    { src: 'cover-3.webp', title: '[어워즈 수상]스킨1004 마다가스카르 센텔라 히알루-시카 워터핏 선세럼 기획 | 올리브영' },
    { src: 'cover-4.webp', title: '[보습민감/모공세정] 라곰 저자극 마이크로 포어 클렌징 오일 200ml | 올리브영' },
    { src: 'cover-5.webp', title: '[깎아쓰는클밤] 차앤박 프로폴리스 딥세린 클렌징밤 50ml | 올리브영' },
    { src: 'cover-6.webp', title: '[대용량/약산성] 세타필 젠틀 바디워시 리프레싱 1,000ml | 올리브영' },
    { src: 'cover-7.webp', title: '기획전 | 올리브영' },
    { src: 'cover-8.webp', title: '프래그런스 연말 선물 가이드 | 올리브영' },
    { src: 'cover-9.webp', title: '숨사이 실내 고체 탈취제 [300g/250g] (편백&얼그레이/편백) | 올리브영' },
  ];
  // [요청] 폰에서는 폰으로 본 모바일 쇼핑몰 화면(세로로 긴 캡처)을 띄운다. PC 캡처를 세로 화면에
  // 꽉 채우면 한가운데만 크게 잘려 쇼핑몰로 보이지 않았다.
  var TALL_COVERS = [
    { src: 'cover-phone-1.webp', title: '올리브영 명동 타운 | 올리브영' },
    { src: 'cover-phone-2.webp', title: '올영매장 | 올리브영' },
    { src: 'cover-phone-3.webp', title: '선케어 | 올리브영' },
    { src: 'cover-phone-4.webp', title: '카테고리 | 올리브영' },
    { src: 'cover-phone-5.webp', title: '올리브영 온라인몰' },
  ];
  // 세로로 든 폰만 모바일 캡처를 쓴다. 폰을 가로로 돌리면 가로 캡처가 더 잘 맞고, PC는 창을 좁게
  // 띄워도 PC 화면이 자연스럽다. 태블릿도 PC 화면을 쓴다(폰 캡처를 늘리면 어색하다).
  // [이슈] 예전에는 "마우스 없이 손가락으로 쓰는가"(hover: none)로 폰을 가렸는데, 이 값이 기기마다
  // 틀렸다. 갤럭시 폰은 S펜·에어 뷰 때문에 "hover가 된다"고 답해 폰에서 PC 그림이 떴고, 터치 화면
  // 노트북은 "hover가 안 된다"고 답하기도 해 PC(창이 좁을 때)에서 폰 그림이 떴다. 폰인지는 브라우저가
  // 밝히는 기기 종류(모바일 UA - 태블릿은 "Mobile"이 없다)로 가린다.
  var PHONE_UA = /iPhone|iPod|Android.*Mobile|Mobile.*Android|Windows Phone/i;
  var isPhone = PHONE_UA.test(navigator.userAgent || '');
  var portraitQuery = window.matchMedia ? window.matchMedia('(orientation: portrait)') : null;
  function tall() { return isPhone && (portraitQuery ? portraitQuery.matches : window.innerHeight >= window.innerWidth); }
  var overlay = null;
  var savedTitle = null;
  var savedOverflow = '';
  var lastSrc = null;
  var lastPointer = 'mouse';
  var swallowUntil = 0;
  var TAP_GUARD_MS = 500;
  // [요청] 두 손가락을 함께 대고 이만큼 누르고 있어야 바뀐다. 처음엔 2초였는데 길게 느껴진다고 해서 줄였다.
  var HOLD_MS = 1500;
  var LAND_MS = 1000;  // 두 번째 손가락은 첫 손가락이 닿고 이 안에 닿아야 한다(오래 대고 있던 엄지와 구분)
  // [이슈] 30px(폰에서 5mm쯤)로는 너무 빡빡했다. 엄지로 꾹 누르고 있으면 손가락이 구르며 그만큼은 밀려서,
  // 재던 것이 조용히 무효가 되고 손을 뗐다 다시 눌러야 가려졌다("2초보다 더 길게 눌러야 뜬다").
  var HOLD_MOVE = 60;   // 누르는 동안 한 손가락이라도 이만큼(px, 1cm쯤) 넘게 밀리면 스크롤로 본다
  var PINCH_MOVE = 60;  // 두 손가락 사이가 이만큼 넘게 벌어지거나 좁혀지면 확대로 본다

  function covers() { return tall() ? TALL_COVERS : WIDE_COVERS; }

  // 미리 받아 둔다. 급할 때 누르는 기능인데, 그때 그림을 받느라 한 박자 늦으면 안 된다.
  // 지금 화면에 맞는 쪽만 받고(폰 데이터를 아낀다), 폰을 돌리면 그쪽 그림을 마저 받는다.
  var preloaded = {};
  function preload() {
    covers().forEach(function (cover) {
      if (preloaded[cover.src]) return;
      preloaded[cover.src] = true;
      var img = new Image();
      img.src = cover.src;
    });
  }
  preload();
  if (portraitQuery && portraitQuery.addEventListener) portraitQuery.addEventListener('change', preload);
  else if (portraitQuery && portraitQuery.addListener) portraitQuery.addListener(preload);

  // 매번 무작위로 고르되 방금 것과 같은 그림은 피한다.
  function pick() {
    var list = covers();
    var cover;
    do { cover = list[Math.floor(Math.random() * list.length)]; } while (list.length > 1 && cover.src === lastSrc);
    lastSrc = cover.src;
    return cover;
  }

  // 내 화면이 가려졌는지/돌아왔는지 페이지에 알린다. 페이지가 자기 연결로 서버에 전하고,
  // 서버는 가려진 동안 나를 기다리는 제한시간을 멈춘다(web/cover-pause.js).
  function announce(covered) {
    try { document.dispatchEvent(new CustomEvent('boss-cover-state', { detail: { covered: covered } })); } catch (error) { /* 알리지 못해도 화면은 그대로 */ }
  }

  function show() {
    if (overlay) return; // 이미 가려져 있다(남이 가린 신호가 겹쳐 와도 그대로)
    var cover = pick();
    overlay = document.createElement('div');
    overlay.id = 'boss-cover';
    overlay.setAttribute('aria-hidden', 'true');
    // 인라인 style 속성은 CSP(style-src 'self')가 막으므로 CSSOM으로만 지정한다.
    var s = overlay.style;
    s.position = 'fixed'; s.top = '0'; s.left = '0'; s.right = '0'; s.bottom = '0';
    s.zIndex = '2147483647'; s.background = '#fff'; s.cursor = 'default';
    var img = document.createElement('img');
    img.src = cover.src;
    img.alt = '';
    img.draggable = false;
    var i = img.style;
    i.display = 'block'; i.width = '100%'; i.height = '100%';
    i.objectFit = 'cover'; i.objectPosition = 'center top';
    // 폰에서 그림을 길게 누르면 뜨는 "이미지 저장" 메뉴·글자 선택을 막는다.
    s.setProperty('-webkit-touch-callout', 'none'); s.setProperty('-webkit-user-select', 'none'); s.userSelect = 'none';
    overlay.appendChild(img);
    // 가린 뒤에 누른 키·클릭이 뒤의 게임으로 새지 않게, 그림 위에서 전부 멈춘다.
    ['dblclick', 'mousedown', 'mouseup', 'wheel', 'touchstart'].forEach(function (type) {
      overlay.addEventListener(type, function (event) { event.stopPropagation(); if (type !== 'touchstart') event.preventDefault(); }, { passive: false });
    });
    // [모바일] 폰에는 우클릭도 Esc도 없어서, 남이 가린 화면을 풀 방법이 새로고침뿐이었다. 그동안
    // 게임은 그 사람을 기다렸다(포커·블랙잭·라이어는 차례마다 최대 3분, 더 마인드는 통째로 멈춤).
    // 손가락(펜)으로 한 번 누르면 돌아온다. 마우스 클릭으로는 그대로다(데스크톱은 우클릭·Esc).
    // 그림이 뜬 뒤 그림 위에서 시작한 누르기만 센다. 누르고 있던 중에 남이 가리면, 손을 떼는 순간의
    // click이 방금 뜬 그림에 맞아 곧바로 풀려 버렸다(상사 앞에서 이 사람 화면만 게임이 드러났다).
    var pressedHere = false;
    overlay.addEventListener('pointerdown', function (event) { pressedHere = event.pointerType === 'touch' || event.pointerType === 'pen'; });
    // 누르기의 마지막 이벤트(click)에서 걷는다. 먼저 걷으면 뒤따르는 click이 그림 밑의 버튼을 누른다.
    overlay.addEventListener('click', function (event) {
      event.stopPropagation();
      event.preventDefault();
      if (!pressedHere) return;
      hide();
      // 풀리는지 몰라 연달아 누른 손가락이 드러난 버튼(폴드·올인 등)을 누르지 않게 잠깐 흘려보낸다.
      swallowUntil = Date.now() + TAP_GUARD_MS;
    });
    document.body.appendChild(overlay);
    savedTitle = document.title;
    document.title = cover.title;
    savedOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    // 입력창에 커서가 있으면 치던 글자가 게임으로 들어가지 않게 뺀다.
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    announce(true);
  }

  function hide() {
    if (!overlay) return;
    overlay.remove();
    overlay = null;
    document.title = savedTitle;
    document.documentElement.style.overflow = savedOverflow;
    announce(false);
  }

  document.addEventListener('pointerdown', function (event) { lastPointer = event.pointerType || 'mouse'; }, true);

  window.addEventListener('click', function (event) {
    if (Date.now() >= swallowUntil) return;
    event.stopPropagation();
    event.preventDefault();
  }, true);

  // 캡처 단계에서 먼저 받는다. 참가자 줄처럼 자기 우클릭 기능이 있는 요소보다 앞서야 한다.
  window.addEventListener('contextmenu', function (event) {
    if (lastPointer === 'touch' || lastPointer === 'pen') {
      // 가린 그림을 길게 누른 것이면 "이미지 저장" 같은 메뉴만 막는다. 풀기는 한 번 누르기로 한다.
      // 두 손가락 누르기를 재는 중이면 길게 누르기 메뉴도 막는다(메뉴가 뜨면 누르기가 끊긴다).
      if (overlay || holdTimer) event.preventDefault();
      return;
    }
    if (!overlay) {
      var target = event.target && event.target.closest ? event.target : null;
      var zone = target && target.closest('[data-keep-contextmenu]');
      if (zone && target.closest(zone.getAttribute('data-keep-contextmenu'))) return;
    }
    event.preventDefault();
    event.stopPropagation();
    toggle();
  }, true);

  // 내가 직접 누른 보스 키(우클릭·두 손가락 1.5초 누르기). 가려져 있으면 돌아오고, 아니면 가린다.
  function toggle() {
    if (overlay) { hide(); return; }
    show();
    // 다른 사람들 화면도 가리도록 각 페이지에 알린다(페이지가 자기 연결로 서버에 보낸다).
    try { document.dispatchEvent(new CustomEvent('boss-cover')); } catch (error) { /* 알림 실패해도 내 화면은 가려져 있다 */ }
  }

  // [요청] 폰: 두 손가락 1.5초 누르기. 터치 이벤트 대신 포인터 이벤트로 손가락을 센다 - 누르던 요소가
  // 그사이 다시 그려져(innerHTML) 문서에서 빠지면 touchend가 window까지 오지 않아 뗀 손가락을 놓쳤다.
  // 포인터는 그럴 때 손가락 아래 요소로 다시 전달된다. 스크롤을 막지 않도록 듣기만 한다.
  var fingers = {};       // 지금 닿아 있는 손가락: pointerId → { x, y(지금 위치), at(닿은 때) }
  var fingerCount = 0;
  var holdTimer = null;
  var holdFrom = null;    // 재기 시작할 때(두 손가락이 다 닿은 순간)의 위치와 두 손가락 사이 거리
  var holdSpent = false;  // 이번에 닿은 손가락들로는 더 바꾸지 않는다(이미 바꿨거나 무효) - 모두 뗄 때까지

  function stopHold(spent) {
    clearTimeout(holdTimer);
    holdTimer = null;
    window.removeEventListener('touchmove', keepTouchMove, true);
    if (spent) holdSpent = true;
  }
  function resetFingers() {
    stopHold(false);
    fingers = {};
    fingerCount = 0;
    holdSpent = false;
  }

  window.addEventListener('pointerdown', function (event) {
    if (event.pointerType !== 'touch') return;
    // 핸들과 드리프트를 같이 누르고 있는 게임 조작 버튼(카트 레이싱)은 보스 키로 세지 않는다.
    if (event.target && event.target.closest && event.target.closest('[data-game-pad]')) return;
    // 닿아 있던 손가락이 없을 때 닿은 첫 손가락이다. 앞에서 뗀 것을 놓쳤더라도 여기서 새로 센다.
    if (event.isPrimary) resetFingers();
    if (fingers[event.pointerId]) return;
    fingers[event.pointerId] = { x: event.clientX, y: event.clientY, at: Date.now() };
    fingerCount += 1;
    if (fingerCount !== 2) { stopHold(fingerCount > 2); return; } // 세 손가락 이상은 이번 동작 전체가 무효
    if (holdSpent) return;
    var first = Infinity;
    Object.keys(fingers).forEach(function (id) { first = Math.min(first, fingers[id].at); });
    if (Date.now() - first > LAND_MS) { holdSpent = true; return; } // 오래 대고 있던 엄지 + 새 손가락
    // 움직임은 두 손가락이 다 닿은 이 순간부터 잰다. 첫 엄지가 두 번째를 기다리는 동안 밀린 것까지 세지 않는다.
    holdFrom = { points: {}, spread: spread() };
    Object.keys(fingers).forEach(function (id) { holdFrom.points[id] = { x: fingers[id].x, y: fingers[id].y }; });
    holdTimer = setTimeout(function () {
      stopHold(true);
      toggle();
    }, HOLD_MS);
    window.addEventListener('touchmove', keepTouchMove, { passive: false, capture: true });
  }, true);
  function spread() {
    var ids = Object.keys(fingers);
    if (ids.length !== 2) return 0;
    var dx = fingers[ids[0]].x - fingers[ids[1]].x;
    var dy = fingers[ids[0]].y - fingers[ids[1]].y;
    return Math.sqrt(dx * dx + dy * dy);
  }
  window.addEventListener('pointermove', function (event) {
    if (event.pointerType !== 'touch') return;
    var finger = fingers[event.pointerId];
    if (!finger) return;
    finger.x = event.clientX;
    finger.y = event.clientY;
    if (!holdTimer) return;
    var from = holdFrom.points[event.pointerId];
    var slid = from && Math.abs(finger.x - from.x) + Math.abs(finger.y - from.y) > HOLD_MOVE;
    var pinched = Math.abs(spread() - holdFrom.spread) > PINCH_MOVE;
    if (slid || pinched) stopHold(true);
  }, true);
  function lift(event) {
    if (event.pointerType !== 'touch' || !fingers[event.pointerId]) return;
    delete fingers[event.pointerId];
    fingerCount -= 1;
    stopHold(true); // 다 누르기 전에 한 손가락이라도 떼면 이번 동작은 무효
    if (fingerCount <= 0) resetFingers();
  }
  window.addEventListener('pointerup', lift, true);
  window.addEventListener('pointercancel', lift, true); // 브라우저가 확대·스크롤로 가져가면 여기로 온다
  document.addEventListener('visibilitychange', resetFingers);

  // [이슈] 실제 폰에서는 두 엄지로 누르고 버티는 동안 손가락이 조금씩 움직이고, 브라우저가 그 작은
  // 움직임을 확대(핀치)·스크롤로 가져가면서 포인터를 취소(pointercancel)해 누르기가 끊겼다. 그래서
  // 두 손으로 눌러도 가려지지 않았다(헤드리스 브라우저의 가짜 터치로는 드러나지 않았다).
  // 두 손가락 누르기를 재는 동안에는 움직임을 브라우저에 넘기지 않는다. 크게 밀거나 벌리면(HOLD_MOVE·
  // PINCH_MOVE를 넘으면) 위의 pointermove가 재기를 멈추므로, 그때부터는 확대·스크롤이 평소대로 된다.
  // (포인터 이벤트가 같은 입력의 터치 이벤트보다 먼저 오므로, 재기 시작한 뒤의 touchmove부터 여기로 온다.)
  // [리뷰] 이 리스너는 재는 동안에만 단다(위의 pointerdown이 달고 stopHold가 뗀다). 늘 달아 두면
  // passive:false 때문에 모든 페이지의 한 손가락 스크롤까지 메인 스레드를 기다렸다.
  function keepTouchMove(event) {
    if (holdTimer && event.cancelable) event.preventDefault();
  }
  // iOS 사파리는 두 손가락 확대를 gesture 이벤트로 시작한다. 재는 동안에는 막는다.
  ['gesturestart', 'gesturechange'].forEach(function (type) {
    window.addEventListener(type, function (event) { if (holdTimer) event.preventDefault(); }, { passive: false });
  });
  // 재는 동안 길게 누르기로 글자 선택이 시작되면(돋보기·선택 손잡이) 역시 누르기가 끊긴다.
  document.addEventListener('selectstart', function (event) { if (holdTimer) event.preventDefault(); });

  // 가려진 동안에는 Esc만 받는다(돌아가기). 다른 키는 뒤의 게임으로 보내지 않는다.
  window.addEventListener('keydown', function (event) {
    if (!overlay) return;
    event.stopPropagation();
    event.preventDefault();
    if (event.key === 'Escape') hide();
  }, true);
  window.bossCover = { show: show, isShown: function () { return !!overlay; } };
}());
