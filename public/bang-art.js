/**
 * 뱅! 카드의 앞면. 원작 카드의 짜임(갈색 = 쓰고 버리는 카드, 파랑 = 앞에 놓는 카드, 위에 이름, 가운데 그림,
 * 왼쪽 아래 무늬·숫자, 총에는 조준 표시 안의 사정거리)을 따르고, 그림은 직접 그린 SVG다.
 */
(function () {
  'use strict';

  var INK = '#2b1708';
  function path(d, fill, extra) { return '<path d="' + d + '" fill="' + (fill || 'none') + '" ' + (extra || '') + '/>'; }
  function circle(x, y, r, fill, extra) { return '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + (fill || 'none') + '" ' + (extra || '') + '/>'; }
  function rect(x, y, w, h, fill, extra) { return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="' + (fill || 'none') + '" ' + (extra || '') + '/>'; }

  var STEEL = '#8d99a6';
  var DARK = '#4a525c';
  var WOOD = '#9a5b2c';
  var GOLD = '#e8b23a';
  var RED = '#c8321f';
  var CREAM = '#fff3d6';

  /** 리볼버. barrel은 총열이 끝나는 x. */
  function revolver(barrel) {
    return path('M24 22H' + barrel + 'V29H24Z', STEEL)
      + path('M' + (barrel - 5) + ' 22v-4h3v4', DARK)
      + path('M12 22q0-4 5-4h12v17H14q-4 0-3-4Z', DARK)
      + rect(18, 21, 13, 11, STEEL, 'rx="3"')
      + path('M18 24.5h13M18 28.5h13')
      + path('M13 33L7 49q-1 4 3 5l8 2q3 0 4-3l3-18Z', WOOD)
      + path('M25 35q1 9 9 7q4-2 3-7')
      + path('M29 35q0 4 2 5')
      + path('M14 18l-5-6 5-1 4 7', DARK);
  }

  /** 장총. lever가 있으면 아래에 레버가 달린다. */
  function rifle(muzzle, lever) {
    return path('M30 25H' + muzzle + 'v5H30Z', STEEL)
      + path('M30 31H' + (muzzle - 8) + 'v4H30Z', WOOD)
      + path('M' + (muzzle - 4) + ' 25v-4h3v4', DARK)
      + path('M17 24h16v12H21Z', DARK)
      + path('M18 25L3 33v15l6 1 13-13Z', WOOD)
      + (lever ? path('M22 36q-1 12 9 10q6-3 1-10', 'none', 'stroke-width="3"') : path('M25 36q0 7 7 5l1-5'))
      + path('M20 24l-3-6 4 0 3 6', DARK);
  }

  function bullet(x, y, s) {
    return '<g transform="translate(' + x + ' ' + y + ') scale(' + s + ')">'
      + path('M0 0h20q12 2 14 7q-2 5-14 7H0Z', GOLD) + path('M20 0v14') + rect(-3, -1, 5, 16, '#b97f22') + '</g>';
  }

  var ART = {
    bang: path('M32 2l6 15 13-10-2 17 14 2-11 10 10 11-15 1 3 15-13-9-7 10-4-13-15 7 6-15-15-5 14-7L6 13l17 4Z', '#f08a1d')
      + path('M32 14l4 10 10-4-5 10 9 5-11 3 2 11-9-7-8 8 0-12-11-1 9-7-6-9 11 3Z', '#ffd84a')
      + circle(32, 32, 6, INK) + circle(30, 30, 2, '#777', 'stroke="none"'),
    missed: path('M5 22h18M2 32h16M8 42h17', 'none', 'stroke-width="3"') + bullet(27, 25, 0.95)
      + path('M40 12q10 3 15 12M42 54q9-3 14-11', 'none', 'stroke-width="2.5"'),
    beer: path('M44 24h7q6 0 6 6v10q0 7-8 7h-5v-6h4q3 0 3-3V31q0-2-3-2h-4Z', CREAM)
      + path('M15 20h30v34q0 4-4 4H19q-4 0-4-4Z', GOLD)
      + path('M22 28v22M30 28v22M38 28v22', 'none', 'stroke="#fbe08a" stroke-width="3"')
      + path('M14 23q-7-2-4-9q3-5 9-3q2-8 11-6q8-4 12 4q9-1 8 8q-1 7-7 6q-1 7-7 2q-4 5-9 0q-3 9-7 1q-3 1-6-3Z', '#fffdf4'),
    panic: rect(33, 6, 24, 34, CREAM, 'rx="3" transform="rotate(14 45 23)"')
      + circle(46, 22, 5, RED, 'stroke="none"')
      + path('M4 60l6-22q2-6 8-8l12-10q5-3 6 1l-6 9 14-6q5-1 4 3l-11 8 11-2q5 0 2 5l-13 6 8 0q4 2 0 5l-14 5-9 10Z', '#e3a876'),
    catbalou: path('M10 8h20l-5 11 7 9-8 10 5 16H10Z', CREAM, 'transform="rotate(-9 20 31)"')
      + path('M36 8h19v46H35l-5-16 8-10-7-9Z', CREAM, 'transform="rotate(11 45 31)"')
      + path('M14 46L50 14M16 14l34 34', 'none', 'stroke="' + RED + '" stroke-width="6" stroke-linecap="round"'),
    duel: '<g transform="translate(-3 4) rotate(-32 22 34) scale(.72)">' + revolver(54) + '</g>'
      + '<g transform="translate(67 4) scale(-1 1) rotate(-32 22 34) scale(.72)">' + revolver(54) + '</g>'
      + path('M32 3l3 7 7 1-5 5 1 8-6-4-6 4 1-8-5-5 7-1Z', GOLD),
    store: rect(9, 26, 46, 33, '#c98d4d') + path('M12 10h40l5 14H7Z', CREAM)
      + path('M20 10l-3 14h10l1-14M36 10l1 14h10l-3-14', RED)
      + path('M7 24q5 9 10 0q5 9 10 0q5 9 10 0q5 9 10 0q5 9 10 0', CREAM)
      + rect(15, 37, 13, 22, WOOD) + rect(35, 37, 15, 12, '#bfe3f2') + path('M42.5 37v12M35 43h15'),
    indians: path('M17 5q34 27 0 54', 'none', 'stroke="' + WOOD + '" stroke-width="5"') + path('M17 5v54')
      + path('M6 32h45', 'none', 'stroke-width="3"') + path('M47 24l15 8-15 8 4-8Z', STEEL)
      + path('M6 32l-4-8h9l6 8-6 8H2Z', RED),
    stagecoach: path('M10 36V22q2-12 22-12t22 12v14Z', CREAM) + path('M21 12v24M32 10v26M43 12v24')
      + path('M6 36h52v9H6Z', WOOD) + circle(18, 50, 10, '#c98d4d') + circle(46, 50, 10, '#c98d4d')
      + path('M18 40v20M8 50h20M11 43l14 14M25 43L11 57M46 40v20M36 50h20M39 43l14 14M53 43L39 57')
      + circle(18, 50, 3, DARK) + circle(46, 50, 3, DARK),
    wellsfargo: path('M22 17q-17 17-15 30q2 12 25 12t25-12q2-13-15-30Z', '#c9a063')
      + path('M22 17L16 6q8 5 16 0q8 5 16 0l-6 11Z', '#c9a063') + path('M21 18h22', 'none', 'stroke="' + RED + '" stroke-width="4"')
      + '<text x="32" y="50" text-anchor="middle" font-size="27" font-weight="700" font-family="Georgia,serif" fill="' + INK + '" stroke="none">$</text>',
    gatling: path('M24 15h37v5H24ZM24 21h39v5H24ZM24 27h37v5H24Z', STEEL) + rect(48, 13, 4, 21, DARK)
      + rect(11, 12, 18, 23, DARK, 'rx="4"') + path('M11 20H4v-8', 'none', 'stroke-width="3"') + circle(4, 11, 3, WOOD)
      + path('M22 35L8 60M24 35l14 25', 'none', 'stroke="' + WOOD + '" stroke-width="5"') + circle(28, 44, 12, '#c98d4d')
      + path('M28 32v24M16 44h24M20 36l16 16M36 36L20 52') + circle(28, 44, 3, DARK),
    saloon: rect(5, 5, 54, 14, WOOD, 'rx="2"')
      + '<text x="32" y="16" text-anchor="middle" font-size="11" font-weight="700" font-family="Georgia,serif" fill="' + CREAM + '" stroke="none">SALOON</text>'
      + path('M11 19v42M53 19v42', 'none', 'stroke-width="4"')
      + path('M13 29q9-6 17 2v21q-8-5-17 0Z', '#c98d4d') + path('M51 29q-9-6-17 2v21q8-5 17 0Z', '#c98d4d')
      + path('M16 35h11M16 40h11M16 45h11M37 35h11M37 40h11M37 45h11'),
    barrel: path('M16 6h32q9 12 9 26t-9 26H16Q7 46 7 32T16 6Z', '#b5733a')
      + path('M23 6q-6 26 0 52M32 6v52M41 6q6 26 0 52')
      + path('M11 15h42M9 20h46M9 44h46M11 49h42', 'none', 'stroke="' + DARK + '" stroke-width="3"'),
    scope: circle(32, 32, 25, '#cfeaf5', 'stroke="' + DARK + '" stroke-width="7"') + circle(32, 32, 28.5) + circle(32, 32, 13)
      + path('M32 3v22M32 39v22M3 32h22M39 32h22', 'none', 'stroke-width="3"') + circle(32, 32, 3, RED),
    mustang: path('M15 61q-2-22 8-34l4-9-1-14 10 9 4-7 2 11q9 6 16 22q3 7-3 9q-5 3-9-2l-9-6q-3 8 3 20Z', '#9a5b2c')
      + path('M26 12q-15 8-16 27l7-5q-6 11-5 21l8-8q-2-18 10-31Z', '#3b2010')
      + circle(39, 23, 2.5, INK) + circle(53, 41, 1.5, INK),
    jail: path('M8 60V24Q8 4 32 4t24 20v36Z', '#a79b8c') + path('M15 55V26q0-15 17-15t17 15v29Z', '#2d2620')
      + path('M23 13v42M32 11v44M41 13v42M15 28h34M15 43h34', 'none', 'stroke="#b9c1c9" stroke-width="3.5"')
      + rect(27, 31, 10, 9, GOLD, 'rx="2"'),
    dynamite: '<g transform="rotate(12 30 40)">' + rect(11, 22, 12, 38, RED, 'rx="3"') + rect(23, 19, 12, 41, '#e24329', 'rx="3"') + rect(35, 22, 12, 38, RED, 'rx="3"')
      + rect(9, 36, 40, 9, '#3b2a1c') + path('M29 19q-1-12 12-12', 'none', 'stroke-width="3"') + '</g>'
      + path('M47 2l3 7 8-3-4 7 8 4-9 1 2 8-6-6-5 6v-9l-8-1 8-4-3-7 6 4Z', GOLD),
    volcanic: revolver(46) + bullet(38, 40, 0.5) + bullet(40, 50, 0.5),
    schofield: revolver(54),
    remington: revolver(62) + path('M31 30h17v4H31Z', DARK),
    carabine: '<g transform="rotate(-32 30 34) translate(-4 -6) scale(1.18)">' + rifle(52, false) + '</g>',
    winchester: '<g transform="rotate(-32 32 34) translate(-1 -2) scale(1.04)">' + rifle(63, true) + '</g>',
    deck: rect(18, 6, 34, 48, '#8a4b22', 'rx="4"') + rect(12, 10, 34, 48, '#a45f2d', 'rx="4"') + circle(29, 34, 11, GOLD) + circle(29, 34, 4, INK),
    hand: rect(8, 14, 24, 38, CREAM, 'rx="3" transform="rotate(-22 20 33)"') + rect(32, 14, 24, 38, CREAM, 'rx="3" transform="rotate(22 44 33)"')
      + rect(20, 9, 24, 40, '#a45f2d', 'rx="3"') + '<text x="32" y="39" text-anchor="middle" font-size="22" font-weight="700" fill="' + CREAM + '" stroke="none">?</text>'
  };

  var BLUE = { barrel: 1, scope: 1, mustang: 1, jail: 1, dynamite: 1, volcanic: 1, schofield: 1, remington: 1, carabine: 1, winchester: 1 };
  var RANGE = { volcanic: 1, schofield: 2, remington: 3, carabine: 4, winchester: 5 };

  function svg(key) {
    return '<svg viewBox="0 0 64 64" aria-hidden="true" stroke="' + INK + '" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">' + (ART[key] || '') + '</svg>';
  }

  /** 총의 사정거리: 원작처럼 조준 표시 안에 숫자. */
  function sight(range) {
    return '<span class="range" aria-label="사정거리 ' + range + '"><svg viewBox="0 0 40 40" aria-hidden="true">'
      + circle(20, 20, 14, '#fffaf0', 'stroke="' + INK + '" stroke-width="3"')
      + path('M20 1v9M20 30v9M1 20h9M30 20h9', 'none', 'stroke="' + INK + '" stroke-width="3.5"')
      + '<text x="20" y="27" text-anchor="middle" font-size="20" font-weight="900" fill="' + RED + '">' + range + '</text></svg></span>';
  }

  /** 카드 앞면의 속. 이름과 설명은 부르는 쪽이 이미 이스케이프해서 준다. */
  function face(key, title, corner, red) {
    return '<b class="title' + (title.length >= 6 ? ' long' : '') + '">' + title + '</b>'
      + '<span class="art">' + svg(key) + '</span>'
      + (RANGE[key] ? sight(RANGE[key]) : '')
      + '<small class="pip' + (red ? ' red' : '') + '">' + corner + '</small>';
  }

  window.BangArt = { face: face, blue: function (key) { return !!BLUE[key]; }, range: function (key) { return RANGE[key] || 0; }, keys: Object.keys(ART) };
}());
