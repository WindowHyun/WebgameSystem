/* 포커·블랙잭의 남은 시간(안내 줄 오른쪽의 "00초").
   서버는 상태를 보낼 때의 남은 시간만 알려 준다. 그다음은 이 화면이 센다(서버 시계와 맞출 필요가 없다). */
(function () {
  'use strict';
  var el = document.getElementById('turn-time');
  var endsAt = null;
  var frozenMs = null; // 차례인 사람의 화면이 가려져 멈춘 동안

  function draw() {
    if (endsAt === null) { el.textContent = ''; el.classList.remove('urgent'); return; }
    var left = frozenMs !== null ? frozenMs : Math.max(0, endsAt - performance.now());
    var seconds = Math.ceil(left / 1000);
    el.textContent = frozenMs !== null ? '멈춤' : seconds + '초';
    el.classList.toggle('urgent', frozenMs === null && seconds <= 5);
  }

  window.TurnClock = {
    sync: function (state) {
      var ms = state.turnRemainingMs;
      var running = ms !== null && ms !== undefined;
      endsAt = running ? performance.now() + ms : null;
      frozenMs = running && state.paused ? ms : null;
      draw();
    },
  };
  setInterval(draw, 200);
}());
