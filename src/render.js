// 캔버스 렌더. 왼쪽이 플레이어(몬스터), 오른쪽이 적(인간 용사).
//
// 몬스터는 도감 시트에서 잘라낸 대표 포즈 1장만 있다(tools/make-monster-sprites.mjs).
// 그래서 공격·피격 연출은 프레임이 아니라 스쿼시·런지·셰이크로 만든다(DESIGN.md §12).
// 용사는 Idle/Attack/Hit/Dead 프레임이 멀쩡해서 프레임 애니를 그대로 쓴다.
import { B, heroAt, zoneAt, sceneEvery, heroPool } from './balance.js';
import { S } from './state.js';
import { R, enrage, gateSecondsLeft, gateSoft, CHAIN_WARM, DANGER_AT, WAVE_IN_SEC, HEAVY_SEC, FOE_POSE } from './combat.js';
import { pick, preload, boxOf, frameCount, evoPrefix } from './sprites.js';
import { activeCompanions, compImage, monTier, skyCompanions } from './companions.js';
import { L0, ratio, fmt } from './logmath.js';
import { t as tr } from './i18n.js';

const WAVES = B.stage.waves;
// 세로로 긴 폰 화면에서 위쪽이 텅 비어 보였다 — 바닥을 올려 전투를 화면 가운데로 끌어온다
const GROUND = 0.70;
// 전투는 한 줄이 아니라 **앞뒤가 있는 바닥면**에서 벌어진다. 모두 같은 선에 세우면
// 종이인형처럼 보이고, 캐릭터를 키우면 화면이 금방 꽉 찬다. 레퍼런스는 작은 캐릭터를
// 깊이를 두고 흩어 놓는다 — 뒤쪽은 위에 작게, 앞쪽은 아래에 크게.
const LANE_BACK = 0.60, LANE_FRONT = 0.82;
const laneY = d => H * (LANE_BACK + d * (LANE_FRONT - LANE_BACK));
const laneS = d => 0.80 + d * 0.38;
/** 방패병이 방패를 든 중인가 (combat.guarding 과 같은 판정) */
const guardOn = e => e.guardCyc !== undefined && e.guardCyc >= e.hero.trait.open;
// 적 깊이 줄(0 = 멀리 · 1 = 가까이). 진형 순서대로 앞에서 뒤로 서므로 중간 범위에서만 엇갈리게 하고,
// **맨 뒤 적은 늘 가장 먼 줄**(REAR_LANE)에 세운다 — 가까운 줄에 서면 크게 그려져 앞에 있는 것처럼 읽혔다.
const FOE_LANES = [0.60, 0.40, 0.70, 0.50];
const REAR_LANE = 0.24;
// 진영 색: 왼쪽(몬스터)이 나, 오른쪽(용사)이 적
const ALLY = '#7fe0a0';
const FOE = '#ff8a8a';
let cv, ctx, W = 0, H = 0, DPR = 1;
let t = 0;

export function initRender(canvas) {
  cv = canvas;
  ctx = cv.getContext('2d');
  resize();
  addEventListener('resize', resize);
}

export function resize() {
  if (!cv) return;
  DPR = Math.min(devicePixelRatio || 1, 2);
  W = cv.clientWidth;
  H = cv.clientHeight;
  if (!W || !H) return;
  cv.width = Math.round(W * DPR);
  cv.height = Math.round(H * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  ctx.imageSmoothingEnabled = false;
}

// 구름은 천천히 흐른다
const CLOUDS = Array.from({ length: 5 }, (_, i) => ({
  x: Math.random(), y: 0.12 + Math.random() * 0.3, s: 0.6 + Math.random() * 0.7, sp: 0.004 + Math.random() * 0.006,
}));
// 먼 나무 / 가까운 덤불 — 위치를 고정해 화면이 흔들리지 않게
const TREES = Array.from({ length: 9 }, (_, i) => ({ x: (i + 0.5) / 9 + (Math.random() - 0.5) * 0.05, s: 0.7 + Math.random() * 0.6 }));
const BUSHES = Array.from({ length: 7 }, (_, i) => ({ x: (i + 0.5) / 7 + (Math.random() - 0.5) * 0.08, s: 0.7 + Math.random() * 0.5 }));

function hill(cx, cy, rx, ry, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, Math.PI, 0);
  ctx.fill();
}
function pine(x, baseY, h, dark) {
  const w = h * 0.52;
  ctx.fillStyle = dark ? '#2f6b45' : '#3f8b55';
  for (let i = 0; i < 3; i++) {
    const t = i / 3, yTop = baseY - h + h * t * 0.55, hw = w * (1 - t * 0.28);
    ctx.beginPath();
    ctx.moveTo(x, yTop);
    ctx.lineTo(x + hw / 2, yTop + h * 0.42);
    ctx.lineTo(x - hw / 2, yTop + h * 0.42);
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillStyle = '#6b4a2e';
  ctx.fillRect(x - h * 0.05, baseY - h * 0.12, h * 0.1, h * 0.12);
}

// assets/bg/<zone>.png 가 있으면 그걸 쓴다. 없으면 아래 캔버스 그림이 그대로 나온다.
// 404 는 한 번만 확인하고 기억해서, 없는 파일을 매 프레임 다시 요청하지 않는다.
const BG = new Map();

// 패럴랙스 층 — assets/bg/layers/<zone>_{1_sky,2_mid,3_ground}.png.
// 셋이 **다 준비됐을 때만** 쓴다. 한 장이라도 없으면 통짜 배경으로 폴백한다
// (아트가 한 지역씩 들어와도 게임이 안 깨지게).
// 층 정의. **하늘은 선택이다** — 중경이 지평선 위를 전부 덮고 있으면 하늘은 한 픽셀도
// 안 보인다(실측 0.0%). 그런 지역에 하늘 파일을 두면 2.6MB 를 받아서 안 그리는 꼴이라
// 빼 뒀다. 나중에 중경 위쪽을 투명하게 고치면 파일만 다시 넣으면 된다 — 코드는 그대로다.
const LAYER_DEF = [
  { n: '1_sky', speed: 0.15, optional: true },
  { n: '2_mid', speed: 0.45 },
  { n: '3_ground', speed: 1.00 },
];
const LAYERS = new Map();
/**
 * 그릴 층들 또는 상태값.
 *   배열  → 그린다
 *   'wait' → 아직 받는 중. **통짜 배경을 부르면 안 된다** — 그걸 부르는 순간
 *            층과 통짜를 둘 다 받아 지역당 289KB 를 더 쓴다(10지역 3.3MB).
 *   null   → 필수 층이 없다. 통짜로 폴백한다.
 */
function bgLayers(key) {
  if (!LAYERS.has(key)) {
    LAYERS.set(key, LAYER_DEF.map(d => {
      const im = new Image();
      im.src = new URL(`../assets/bg/layers/${key}_${d.n}.png`, import.meta.url).href;
      im.onerror = () => { im.failed = true; };
      im.speed = d.speed; im.optional = d.optional;
      return im;
    }));
  }
  const set = LAYERS.get(key);
  if (set.some(im => im.failed && !im.optional)) return null;
  const ready = set.filter(im => im.complete && im.naturalWidth > 0);
  const need = set.filter(im => !im.optional);
  if (!need.every(im => im.complete && im.naturalWidth > 0)) {
    // 선택 층만 실패한 거면 기다릴 이유가 없다
    return need.every(im => im.failed) ? null : 'wait';
  }
  return ready;
}

function bgImage(key) {
  if (!BG.has(key)) {
    const im = new Image();
    im.src = new URL('../assets/bg/' + key + '.png', import.meta.url).href;
    im.onerror = () => BG.set(key, null);
    BG.set(key, im);
  }
  const im = BG.get(key);
  return im && im.complete && im.naturalWidth > 0 ? im : null;
}
/** 캔버스를 꽉 채우도록 잘라 그린다 (cover) */
function drawCover(img) {
  const ar = img.naturalWidth / img.naturalHeight;
  let dw = W, dh = W / ar;
  if (dh < H) { dh = H; dw = H * ar; }
  ctx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
}

// ── 배경 스크롤 — "앞으로 나아가는" 느낌의 전부 ─────────────
// 레퍼런스(Legend of Slime)는 배경을 통짜로 그리지 않는다. 벽·바닥·소품 조각
// (bg_ch1_in_wall_01/02/03, in_ground_gray/wood, bookshelf, candlestick…)을
// 이어 붙여 **흘려보낸다.** 캐릭터가 움직여서가 아니라 세상이 흘러서 전진으로 읽힌다.
//
// 우리 배경은 1080×600 통짜라 가로로 이을 수 없다. 대신 **거울 타일링**을 쓴다 —
// 원본과 좌우반전본을 번갈아 깔면 맞닿는 가장자리가 같은 픽셀이라 이음매가 없다.
// 어떤 그림에도 통하고, 새 아트가 필요 없다.
let bgX = 0;        // 누적 이동 거리(px)
let bgRush = 0;     // 전진 가속 잔여 시간(초)
const BG_WALK = 10; // 평소 걷는 속도(px/초) — 있는 줄도 모를 만큼 느려야 어지럽지 않다
const BG_RUSH = 190; // 웨이브·스테이지를 깼을 때의 가속

/** 전진 연출. 진척이 생긴 순간에만 부른다(웨이브/스테이지 클리어). */
export function bgAdvance(sec = 0.55) { bgRush = Math.max(bgRush, sec); }

/**
 * 층 하나를 offset 만큼 밀어서 깐다.
 * **offset 은 받기만 한다** — 누적은 drawBG 에서 프레임당 한 번만 한다.
 * 층마다 누적하면 이동 속도가 층 수만큼 곱해진다(아트 담당이 짚어 준 함정).
 */
function drawScroll(img, offset) {
  const ar = img.naturalWidth / img.naturalHeight;
  let dw = W, dh = W / ar;
  if (dh < H) { dh = H; dw = H * ar; }
  const y = (H - dh) / 2;

  // 주기는 원본+반전 = 2칸. 그 안에서만 돌면 offset 이 아무리 커져도 정밀도가 상하지 않는다
  const period = dw * 2;
  let bgX = ((offset % period) + period) % period;
  // **보이는 칸만** 그린다. 화면 밖까지 그리면 배경 한 장이 매 프레임 6번 깔려
  // 폰에서 채우기 비용이 그대로 늘어난다(여긴 전체 화면 크기다).
  let i = Math.floor(bgX / dw);          // 지금 왼쪽 끝에 걸친 칸
  for (let x = i * dw - bgX; x < W; x += dw, i++) {
    if (i % 2) {                          // 홀수 칸은 좌우반전 — 맞닿는 가장자리가 같은 픽셀이라 이음매가 없다
      ctx.save();
      ctx.translate(x + dw, y);
      ctx.scale(-1, 1);
      ctx.drawImage(img, 0, 0, dw, dh);
      ctx.restore();
    } else {
      ctx.drawImage(img, x, y, dw, dh);
    }
  }
}

// ── 동료 공격 연출 ───────────────────────────────────────────
// **전적으로 연출이다.** 피해는 리드의 LDPS 하나로 끝나 있고(동료 뽑기 효과 gC 도 거기 들어간다),
// 여기서 나가는 탄은 수치를 1 도 건드리지 않는다. 그래서 combat.js 가 아니라 렌더가 통째로 들고 있다 —
// 전투 로직에 연출이 섞이면 "맞췄는데 왜 피해가 다르지" 를 나중에 의심하게 된다.
//
// 리드의 공격 주기에 묶지 않는다. 깊은 층에서는 공격속도가 올라 초당 수십 발이 되는데
// 동료 12기가 같이 쏘면 화면이 탄막이 된다. 각자 느린 제 주기로 쏜다.
const ALLY_PERIOD = 1.15;       // 한 기가 쏘는 간격(초)
let allyUnits = [];             // 이번 프레임의 사격 주체 {px,py,sz,w}
const allyBolts = [];
let allyT = [];                 // 기체별 다음 발사까지 남은 시간

function allyTick(dt, units, target) {
  if (allyT.length !== units.length) {
    // 기수가 바뀌면 위상을 고르게 흩는다 — 같이 쏘면 한 덩어리로 보인다
    allyT = units.map((_, i) => ALLY_PERIOD * ((i + 0.5) / Math.max(1, units.length)));
  }
  for (let i = 0; i < units.length; i++) {
    allyT[i] -= dt;
    if (allyT[i] > 0) continue;
    allyT[i] += ALLY_PERIOD;
    if (!target) continue;                       // 때릴 게 없으면 쏘지 않는다
    const u = units[i];
    allyBolts.push({
      x0: u.px, y0: u.py, x1: target.x, y1: target.y,
      t: 0, dur: 0.26, color: u.w.color, shape: u.w.shape || 'orb', sz: u.sz,
    });
    if (allyBolts.length > 40) allyBolts.shift();
  }
  for (const b of allyBolts) b.t += dt;
  for (let i = allyBolts.length - 1; i >= 0; i--) if (allyBolts[i].t > allyBolts[i].dur + 0.1) allyBolts.splice(i, 1);
}

/** 동료 탄 한 발. 리드 탄(drawBolt)과 모양 집합이 다르다 — 누가 쐈는지 구별돼야 한다. */
function drawAllyBolt(b) {
  const u = Math.min(1, b.t / b.dur);
  if (u >= 1) {                                   // 착탄 — 작게 터진다
    const a = 1 - Math.min(1, (b.t - b.dur) / 0.1);
    if (a <= 0) return;
    ctx.save();
    ctx.globalAlpha = a * 0.75;
    ctx.fillStyle = b.color;
    ctx.beginPath(); ctx.arc(b.x1, b.y1, b.sz * (0.5 + (1 - a) * 0.6), 0, 7); ctx.fill();
    ctx.restore();
    return;
  }
  const x = b.x0 + (b.x1 - b.x0) * u;
  const y = b.y0 + (b.y1 - b.y0) * u - Math.sin(u * Math.PI) * b.sz * 2.2;
  const r = b.sz;
  ctx.save();
  ctx.globalAlpha = 0.3;
  ctx.strokeStyle = b.color;
  ctx.lineWidth = r * 1.1;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x - (b.x1 - b.x0) * 0.035, y - (b.y1 - b.y0) * 0.035);
  ctx.lineTo(x, y);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.shadowColor = b.color;
  ctx.shadowBlur = r * 2;
  ctx.fillStyle = b.color;
  ctx.beginPath();
  if (b.shape === 'wing') {                       // 박쥐 — 날개 두 쪽
    ctx.moveTo(x, y); ctx.lineTo(x - r * 1.6, y - r); ctx.lineTo(x - r * 0.5, y);
    ctx.lineTo(x - r * 1.6, y + r); ctx.lineTo(x, y);
    ctx.moveTo(x, y); ctx.lineTo(x + r * 1.6, y - r); ctx.lineTo(x + r * 0.5, y);
    ctx.lineTo(x + r * 1.6, y + r);
  } else if (b.shape === 'puff') {                // 포자 — 뭉게뭉게
    ctx.arc(x, y, r * 0.9, 0, 7);
    ctx.arc(x + r * 0.8, y - r * 0.4, r * 0.6, 0, 7);
    ctx.arc(x - r * 0.7, y + r * 0.3, r * 0.55, 0, 7);
  } else if (b.shape === 'flame') {               // 도깨비불 — 위로 뾰족
    ctx.moveTo(x, y - r * 1.5); ctx.lineTo(x + r * 0.8, y + r * 0.6);
    ctx.lineTo(x, y + r * 0.2); ctx.lineTo(x - r * 0.8, y + r * 0.6);
  } else if (b.shape === 'rock') {
    ctx.moveTo(x - r, y - r * 0.6); ctx.lineTo(x + r * 0.2, y - r);
    ctx.lineTo(x + r, y + r * 0.3); ctx.lineTo(x - r * 0.3, y + r);
  } else if (b.shape === 'wedge') {
    ctx.moveTo(x + r * 1.4, y); ctx.lineTo(x - r, y - r); ctx.lineTo(x - r * 0.3, y); ctx.lineTo(x - r, y + r);
  } else if (b.shape === 'shard') {
    ctx.moveTo(x + r * 1.3, y); ctx.lineTo(x, y - r * 0.8); ctx.lineTo(x - r * 1.1, y); ctx.lineTo(x, y + r * 0.8);
  } else if (b.shape === 'streak') {
    ctx.moveTo(x + r * 1.6, y - r * 0.4); ctx.lineTo(x - r * 1.2, y); ctx.lineTo(x + r * 1.6, y + r * 0.4);
  } else if (b.shape === 'ring') {
    ctx.arc(x, y, r * 0.95, 0, 7);
  } else if (b.shape === 'bone') {                // 해골새 — 양 끝이 뭉툭한 뼈다귀
    ctx.rect(x - r * 0.9, y - r * 0.28, r * 1.8, r * 0.56);
    ctx.moveTo(x - r * 0.9 + r * 0.42, y - r * 0.38); ctx.arc(x - r * 0.9, y - r * 0.38, r * 0.42, 0, 7);
    ctx.moveTo(x - r * 0.9 + r * 0.42, y + r * 0.38); ctx.arc(x - r * 0.9, y + r * 0.38, r * 0.42, 0, 7);
    ctx.moveTo(x + r * 0.9 + r * 0.42, y - r * 0.38); ctx.arc(x + r * 0.9, y - r * 0.38, r * 0.42, 0, 7);
    ctx.moveTo(x + r * 0.9 + r * 0.42, y + r * 0.38); ctx.arc(x + r * 0.9, y + r * 0.38, r * 0.42, 0, 7);
  } else if (b.shape === 'coin') {
    ctx.ellipse(x, y, r * 0.75, r, 0, 0, 7);
  } else {
    ctx.arc(x, y, r * 0.95, 0, 7);
  }
  ctx.fill();
  ctx.restore();
}

/**
 * 뽑기 동료 — 하늘에 둥둥 뜬다.
 *
 * 수집한 몬스터가 땅을 꽉 채워서(리드 + 6기) 자리가 없었고, 그래서 6종의 그림이
 * 통째로 안 쓰이고 있었다. 하늘로 올리면 지면 캐릭터와 안 겹치고
 * "따라다니는 정령" 으로 읽혀 몬스터와 역할이 헷갈리지 않는다.
 *
 * 등급은 **빛 색**으로 구별한다. 6종이 균등 확률이라 종류로는 세기를 알 수 없고,
 * 실제로 세기를 정하는 건 등급뿐이다 — 보이는 것과 수치가 같은 것을 가리켜야 한다.
 */
// ── 뽑기 동료 등급 연출 ──
// 등급은 그림이 아니라 **연출**로만 갈린다(같은 동료는 등급이 달라도 그림이 같다).
// 예전엔 빛 색과 1px 고리뿐이라, 폰에서 20px 남짓한 동료로는 일반과 희귀를 구별할 수 없었다.
// 몬스터 진화 오라(drawTier)와 같은 말투로 **크기 · 겹 수 · 움직임**을 더한다 — 작게 그려도 읽힌다.
//   일반: 옅은 빛 + 얇은 고리
//   희귀: 진한 빛 + 두꺼운 고리
//   영웅: + 숨 쉬는 후광
//   전설: + 천천히 도는 빛줄기 8줄
//   신화: + 빛줄기 12줄 + 반짝이는 별가루
const rarScale = r => 1 + r * 0.075;
const hexA = (hex, a) => hex + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0');

/**
 * 납작한 그림 보정. drawSprite 는 내용 **높이**를 맞추므로 가로로 넓은 동료(작은 슬라임 · 박쥐 떼 · 그림자,
 * 내용 216×145)가 세로로 긴 도깨비불(152×216)보다 면적이 두 배 가까이 커 보였다.
 * 내용 면적이 비슷해지도록 높이를 √(가로/세로) 로 나눈다. 너무 줄거나 늘지 않게 묶어 둔다.
 */
function flatFix(img, box) {
  const asp = (box.w * img.naturalWidth) / Math.max(1, box.h * img.naturalHeight);
  return Math.max(0.78, Math.min(1.12, 1 / Math.sqrt(asp || 1)));
}

/** 등급 오라. 'back' 은 그림 전(빛 · 고리 · 후광 · 빛줄기), 'front' 는 그림 뒤(별가루). */
function drawRarity(cx, cy, size, r, color, layer, visW = size) {
  ctx.save();
  if (layer === 'back') {
    // ① 몸 둘레 빛 — 등급이 오를수록 넓고 진하다
    const gr = size * (0.85 + r * 0.06);
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, gr);
    g.addColorStop(0, hexA(color, 0.24 + r * 0.1));
    g.addColorStop(1, hexA(color, 0));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, gr, 0, 7); ctx.fill();
    // ② 발밑 고리 — 밝은 지역(설원·용암)에서 묻히지 않게 어두운 테를 먼저 깐다.
    // 몸 폭에 맞추고 발보다 살짝 아래에 둔다 — 몸보다 좁으면 납작한 동료(슬라임·그림자) 뒤에 통째로 가려졌다
    const rx = Math.max(size * 0.4, visW * 0.5), ry = rx * 0.3, fy = cy + size * 0.56;
    const lw = Math.max(1, size * (0.04 + r * 0.022));
    ctx.strokeStyle = 'rgba(10,14,30,.45)';
    ctx.lineWidth = lw + 1.4;
    ctx.beginPath(); ctx.ellipse(cx, fy, rx, ry, 0, 0, 7); ctx.stroke();
    ctx.strokeStyle = hexA(color, 0.6 + r * 0.1);
    ctx.lineWidth = lw;
    ctx.beginPath(); ctx.ellipse(cx, fy, rx, ry, 0, 0, 7); ctx.stroke();
    // ③④ 후광 · 빛줄기는 '겹쳐 밝히기' — 배경 위에 빛이 더해져 어두운 지역에서도 빛나 보인다
    ctx.globalCompositeOperation = 'lighter';
    if (r >= 2) {                                   // 영웅 이상 — 숨 쉬는 후광
      const pulse = 0.85 + 0.15 * Math.sin(t * 2.4 + cx);
      const hr = size * (0.75 + (r - 2) * 0.12) * pulse;
      const hg = ctx.createRadialGradient(cx, cy, 0, cx, cy, hr);
      hg.addColorStop(0, hexA(color, 0.5));
      hg.addColorStop(0.55, hexA(color, 0.2));
      hg.addColorStop(1, hexA(color, 0));
      ctx.fillStyle = hg;
      ctx.beginPath(); ctx.arc(cx, cy, hr, 0, 7); ctx.fill();
    }
    if (r >= 3) {                                   // 전설 이상 — 몸 뒤에서 도는 빛줄기
      ctx.translate(cx, cy);
      ctx.rotate(t * (r >= 4 ? 0.6 : 0.4) + cx);
      const n = r >= 4 ? 12 : 8, len = size * (r >= 4 ? 1.35 : 1.15);
      for (let i = 0; i < n; i++) {
        ctx.rotate(6.2832 / n);
        const lg = ctx.createLinearGradient(0, 0, len, 0);
        lg.addColorStop(0, hexA(color, 0.15));
        lg.addColorStop(0.4, hexA(color, 0.5));
        lg.addColorStop(1, hexA(color, 0));
        ctx.fillStyle = lg;
        const w = size * (i % 2 ? 0.06 : 0.1);
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(len, -w); ctx.lineTo(len, w); ctx.closePath(); ctx.fill();
      }
    }
  } else if (r >= 4) {
    // ⑤ 신화 — 몸 둘레에서 반짝였다 사라지는 별가루 (네 갈래 별)
    ctx.shadowColor = color;
    ctx.shadowBlur = 6;
    for (let i = 0; i < 6; i++) {
      const u = (t * 0.55 + i / 6) % 1;              // 0 → 1 동안 커졌다 작아진다
      const a = i * 1.047 + t * 0.35;
      const d = size * (0.55 + 0.18 * Math.sin(i * 2.1 + t));
      const x = cx + Math.cos(a) * d, y = cy - size * 0.05 + Math.sin(a) * d * 0.8;
      const s = size * 0.11 * Math.sin(u * Math.PI);
      ctx.fillStyle = hexA('#ffffff', 0.9 * Math.sin(u * Math.PI));
      ctx.beginPath();
      ctx.moveTo(x, y - s); ctx.lineTo(x + s * 0.28, y - s * 0.28); ctx.lineTo(x + s, y); ctx.lineTo(x + s * 0.28, y + s * 0.28);
      ctx.lineTo(x, y + s); ctx.lineTo(x - s * 0.28, y + s * 0.28); ctx.lineTo(x - s, y); ctx.lineTo(x - s * 0.28, y - s * 0.28);
      ctx.closePath(); ctx.fill();
    }
  }
  ctx.restore();
}

function drawSky(base) {
  const list = skyCompanions();
  if (!list.length) return;
  // 지면 동료가 약 20px 인데 0.085 로 뒀더니 25px 이라 하늘 쪽이 더 커 보였다 —
  // 멀리 있는 것이 더 크면 거리감이 깨진다. 지면 동료보다 작게 잡는다.
  const h = base * 0.062;
  for (const c of list) {
    const img = compImage(c.id, blinkFrame(c.phase), c.rarity);   // 등급 외형 · 가끔 대기 둘째 장(날갯짓·눈 감기)
    if (!img) continue;
    const r = Math.max(0, Math.min(4, c.rarity || 0));
    const cx = W * c.x;
    const cy = H * c.y + Math.sin(t * 1.6 + c.phase) * h * 0.14;   // 느리게 오르내린다
    const size = h * c.s * rarScale(r);                    // 등급이 높을수록 크다 (일반 ×1 → 신화 ×1.3)
    const box = boxOf('comp', c.id);
    const th = size * flatFix(img, box);
    const visW = th * (box.w * img.naturalWidth) / Math.max(1, box.h * img.naturalHeight);   // 화면에 보이는 몸 폭
    ctx.save();
    drawRarity(cx, cy, size, r, c.color, 'back', visW);
    if (r >= 2) {
      // 영웅 이상 — 윤곽이 등급 색으로 빛난다. 밝은 하늘(숲·설원)에서는 후광이 묻혀서
      // 몸 자체가 빛나야 등급이 읽힌다
      ctx.shadowColor = hexA(c.color, 0.95);
      ctx.shadowBlur = size * (0.2 + (r - 2) * 0.07);
      ctx.shadowOffsetY = 0;
    } else {
      // 밝은 배경에서 그림이 배경에 녹지 않게 어두운 그림자를 깐다
      ctx.shadowColor = 'rgba(8,10,22,.55)';
      ctx.shadowBlur = size * 0.22;
      ctx.shadowOffsetY = size * 0.06;
    }
    drawSprite(img, cx, cy + size * 0.5, th, box, {});
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    drawRarity(cx, cy, size, r, c.color, 'front');
    // 강화가 붙은 것만 작게 표시한다 — 전부 띄우면 하늘이 글자밭이 된다
    if (c.enh > 0) {
      ctx.globalAlpha = 1;
      ctx.font = '800 9px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif';
      ctx.textAlign = 'center';
      ctx.strokeStyle = 'rgba(12,18,34,.8)';
      ctx.lineWidth = 2.5;
      ctx.strokeText('+' + c.enh, cx, cy - size * 0.52);
      ctx.fillStyle = c.color;
      ctx.fillText('+' + c.enh, cx, cy - size * 0.52);
    }
    ctx.restore();
    // 하늘 동료도 쏜다 — 떠 있기만 하면 장식으로 보인다
    allyUnits.push({ px: cx, py: cy + size * 0.1, sz: size * 0.12, w: c.atk });
  }
}

function drawBG(dt) {
  const gy = H * GROUND;
  const key = zoneAt(R.stage).key;

  // 누적은 **여기서 한 번만.** 아래 층들은 이 값에 배속만 곱해 쓴다.
  if (bgRush > 0) bgRush -= dt;
  bgX += (BG_WALK + (bgRush > 0 ? BG_RUSH : 0)) * dt;

  const set = bgLayers(key);
  if (Array.isArray(set)) {        // 먼 하늘은 거의 안 움직이고 발밑 땅은 제 속도로 흐른다
    for (const im of set) drawScroll(im, bgX * im.speed);
    ambTick(dt, key);
    return;
  }
  // 'wait' 면 통짜를 **부르지 않는다**. 부르는 순간 층과 통짜를 둘 다 받는다.
  // 잠깐 아래 그라데이션이 보이는 쪽이 지역당 289KB 를 더 받는 것보다 낫다.
  if (set !== 'wait') {
    const img = bgImage(key);      // 층이 없는 지역 — 통짜 배경을 단층으로 흘린다
    if (img) { drawScroll(img, bgX); ambTick(dt, key); return; }
  }

  // 하늘 — 밝은 낮
  const sky = ctx.createLinearGradient(0, 0, 0, gy);
  sky.addColorStop(0, '#7ec8f2');
  sky.addColorStop(1, '#bfe6f7');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, gy);

  // 구름
  ctx.fillStyle = 'rgba(255,255,255,.85)';
  for (const c of CLOUDS) {
    c.x += c.sp * 0.016;
    if (c.x > 1.2) c.x = -0.2;
    const cx = c.x * W, cy = c.y * gy, r = 13 * c.s;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, 7);
    ctx.arc(cx + r * 0.9, cy + r * 0.15, r * 0.78, 0, 7);
    ctx.arc(cx - r * 0.9, cy + r * 0.2, r * 0.66, 0, 7);
    ctx.fill();
  }

  // 먼 언덕 두 겹 — 깊이감
  hill(W * 0.22, gy + 4, W * 0.42, H * 0.17, '#4f9b62');
  hill(W * 0.78, gy + 4, W * 0.46, H * 0.21, '#449057');

  // 먼 나무
  for (const t of TREES) pine(t.x * W, gy, H * 0.12 * t.s, true);

  // 땅
  const g = ctx.createLinearGradient(0, gy, 0, H);
  g.addColorStop(0, '#79c266');
  g.addColorStop(0.18, '#63ad54');
  g.addColorStop(1, '#3f7a3c');
  ctx.fillStyle = g;
  ctx.fillRect(0, gy, W, H - gy);
  ctx.fillStyle = 'rgba(255,255,255,.10)';
  ctx.fillRect(0, gy, W, 3);

  // 가까운 덤불 — 지면에 디테일
  for (const b of BUSHES) {
    const bx = b.x * W, by = gy + H * 0.055, r = 7 * b.s;
    ctx.fillStyle = '#4e9a4a';
    ctx.beginPath();
    ctx.arc(bx, by, r, 0, 7);
    ctx.arc(bx + r * 0.8, by + r * 0.1, r * 0.75, 0, 7);
    ctx.arc(bx - r * 0.8, by + r * 0.1, r * 0.7, 0, 7);
    ctx.fill();
  }
}

/**
 * 발끝(feetY) 기준으로 스프라이트를 그린다.
 * targetH 는 **캐릭터가 보이는 높이**다 — 캔버스 높이가 아니라 box(내용 경계) 기준이라
 * 캐릭터마다 캔버스 여백이 달라도 같은 크기로 보인다.
 */
function drawSprite(img, cx, feetY, targetH, box, { flip = false, sx = 1, sy = 1, dx = 0, alpha = 1, ring = null, rot = 0, shadow = true, glow = null, glowBlur = 0 } = {}) {
  if (!img) return;
  const iw = img.naturalWidth, ih = img.naturalHeight;
  const bh = Math.max(0.01, box.h), bw = Math.max(0.01, box.w);
  const scale = targetH / (bh * ih);
  const dw = iw * scale * sx, dh = ih * scale * sy;
  // 내용 경계의 아래쪽이 발끝에, 가로 중심이 cx 에 오도록 맞춘다
  const footOff = (box.y + bh) * ih * scale * sy;
  const midOff = (box.x + bw / 2) * iw * scale * sx;
  const visW = bw * iw * scale;

  ctx.save();
  if (shadow) {                 // 날아가는 몸에는 발밑 그림자가 없다
    ctx.globalAlpha = 0.25 * alpha;
    ctx.fillStyle = '#1d3b24';
    ctx.beginPath();
    ctx.ellipse(cx + dx, feetY, visW * 0.45, targetH * 0.07, 0, 0, 7);
    ctx.fill();
  }
  // 진영 고리 — 역할 반전 게임이라 어느 쪽이 내 편인지 한눈에 보여야 한다
  if (ring) {
    ctx.globalAlpha = 0.9 * alpha;
    ctx.strokeStyle = ring;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.ellipse(cx + dx, feetY, visW * 0.5, targetH * 0.08, 0, 0, 7);
    ctx.stroke();
  }
  ctx.globalAlpha = alpha;
  // 도트 그림이라 보간을 끈다. 켜 두면 가장자리가 투명 픽셀과 섞여 흐려지고,
  // 배경이 밝아진 뒤로는 그 흐려진 테두리가 그대로 눈에 띈다. (save/restore 안이라 배경에는 영향 없음)
  ctx.imageSmoothingEnabled = false;
  if (rot) {                    // 몸 한가운데를 축으로 돈다
    const pcx = cx + dx, pcy = feetY - targetH * sy * 0.5;
    ctx.translate(pcx, pcy); ctx.rotate(rot); ctx.translate(-pcx, -pcy);
  }
  ctx.translate(cx + dx - midOff, feetY - footOff);
  if (flip) { ctx.translate(midOff * 2, 0); ctx.scale(-1, 1); }
  // 윤곽 빛 — 그림 가장자리를 따라 색이 번진다(성장 단계 · 등급). 발밑 그림자·고리에는 걸지 않는다
  if (glow && glowBlur > 0) { ctx.shadowColor = glow; ctx.shadowBlur = glowBlur; }
  ctx.drawImage(img, 0, 0, dw, dh);
  ctx.restore();
}

function bar(x, y, w, h, frac, color) {
  ctx.fillStyle = 'rgba(0,0,0,.45)';
  ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
  ctx.fillStyle = '#2a3350';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w * Math.max(0, Math.min(1, frac)), h);
}

// ── 레벨에 따른 외형 변화 ──
// 레벨 1마다 바꾸면 변화가 안 읽히므로 **마일스톤 티어**(10·25·50·75·100)를 단위로 쓴다.
// 그 지점은 이미 공격력 보너스를 주는 자리라, 보이는 변화와 보상이 같이 온다.
// 진짜 진화 그림이 오기 전까지의 몫이다 — 그림 없이 캔버스로만 티를 낸다.
// 단계가 오를수록 **겹이 늘어난다** — 고리 하나로는 Lv.10 과 Lv.90 이 거의 같아 보였다.
//   Lv10 발밑 빛 + 퍼지는 파문 · Lv25 허리를 도는 빛 + 떠오르는 빛가루 · Lv50 몸 뒤 후광 · Lv75 도는 빛줄기 · Lv100 무지개 + 별
// Lv10 · 25 는 처음엔 고리 색과 작은 빛가루뿐이라 Lv0 과 거의 같아 보였다(2026-11-13) — **움직임**을 더했다.
// 색은 동 · 은 · 금 · 보라 · 무지개.
// 1단계 동색은 진하게 둔다 — 옅은 동색(224,163,112)은 노란 풀밭 위에서 거의 안 보였다(2026-11-13)
const TIER_RGB = [null, [240, 146, 72], [214, 228, 255], [255, 211, 77], [196, 168, 255]];
const tierScale = tier => 1 + tier * 0.03;        // 티어마다 3% 씩 커진다
const tierRGBA = (tier, a, shift = 0) => (tier >= 5
  ? `hsla(${Math.round(t * 70 + shift) % 360},95%,68%,${a})`
  : `rgba(${TIER_RGB[tier].join(',')},${a})`);

/**
 * 성장 오라. layer 'back' 은 그림 **전에**(발밑 빛 · 후광 · 빛줄기), 'front' 는 **뒤에**(빛가루 · 별).
 * strength 는 진하기 — 리드 1, 동료는 은은하게(전장이 빛 덩어리가 되면 누가 주인공인지 흐려진다).
 */
function drawTier(cx, cy, size, tier, strength = 1, layer = 'back') {
  if (!tier) return;
  tier = Math.min(tier, 5);
  const mid = cy - size * 0.5;
  // 은빛(2단계)은 밝은 배경(숲 하늘·설원)에서 흰색과 구별이 안 된다 — 푸른 빛번짐을 둘러 윤곽을 세운다
  const glowCol = tier === 2 ? 'rgba(90,140,255,.95)' : tierRGBA(tier, 1);
  // ②' 허리를 도는 빛 — Lv.25 부터. 앞을 지날 때는 몸 앞(front), 뒤를 지날 때는 몸 뒤(back)에 그려 입체로 돈다
  const orbit = front => {
    if (tier < 2) return;
    const n = tier >= 4 ? 3 : 2;
    const rx = size * 0.58, ry = size * 0.16, oy = mid + size * 0.12;
    for (let i = 0; i < n; i++) {
      const a = t * 1.7 + i * (6.2832 / n) + cx * 0.013;
      if ((Math.sin(a) > 0) !== front) continue;
      const near = front ? 1.15 : 0.8;                       // 뒤로 돌면 작고 흐리다
      const s = (2.2 + tier * 0.3) * near * (0.6 + strength * 0.4);
      ctx.shadowColor = glowCol;
      ctx.shadowBlur = 7;
      for (let k = 4; k >= 0; k--) {                         // 꼬리 — 지나온 자리를 짧게 남긴다
        const ak = a - k * 0.14;
        ctx.fillStyle = tierRGBA(tier, Math.min(1, (k ? 0.5 - k * 0.1 : 1) * near * strength));
        ctx.beginPath(); ctx.arc(cx + Math.cos(ak) * rx, oy + Math.sin(ak) * ry, s * (1 - k * 0.16), 0, 7); ctx.fill();
      }
      ctx.shadowBlur = 0;
    }
  };
  ctx.save();
  if (layer === 'back') {
    // ① 발밑 빛 — 납작한 타원 그라데이션 + 고리
    ctx.save();
    ctx.translate(cx, cy); ctx.scale(1, 0.3);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, size * 0.85);
    g.addColorStop(0, tierRGBA(tier, 0.85 * strength));
    g.addColorStop(0.6, tierRGBA(tier, 0.35 * strength));
    g.addColorStop(1, tierRGBA(tier, 0));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, size * 0.85, 0, 7); ctx.fill();
    ctx.restore();
    // 밝은 배경(설원)에서 빛이 묻히지 않게 고리 아래에 어두운 테를 한 번 깐다
    ctx.strokeStyle = `rgba(10,14,30,${0.4 * strength})`;
    ctx.lineWidth = 3.2 + tier * 0.4;
    ctx.beginPath(); ctx.ellipse(cx, cy, size * 0.5, size * 0.16, 0, 0, 7); ctx.stroke();
    ctx.strokeStyle = tierRGBA(tier, Math.min(1, (0.62 + tier * 0.08) * strength));
    ctx.lineWidth = 1.9 + tier * 0.4;
    ctx.beginPath(); ctx.ellipse(cx, cy, size * 0.5, size * 0.16, 0, 0, 7); ctx.stroke();
    // ①' 파문 — Lv.10 부터. 발밑 고리가 약 1.8초마다 바깥으로 퍼지며 사라진다.
    // 고리 색만 바뀌어서는 Lv.0 과 구별이 안 됐다 — 움직이는 것이 있어야 작은 화면에서도 '붙었다' 가 읽힌다
    {
      const u = (t * 0.55 + cx * 0.01) % 1;
      const rr = 0.5 + u * 0.55;
      const lw = (2.4 + tier * 0.3) * (1 - u * 0.5);
      ctx.strokeStyle = `rgba(10,14,30,${(1 - u) * 0.35 * strength})`;   // 밝은 풀밭에서도 선이 서게
      ctx.lineWidth = lw + 1.6;
      ctx.beginPath(); ctx.ellipse(cx, cy, size * rr, size * rr * 0.32, 0, 0, 7); ctx.stroke();
      ctx.strokeStyle = tierRGBA(tier, Math.min(1, (1 - u) * 0.95 * strength));
      ctx.lineWidth = lw;
      ctx.beginPath(); ctx.ellipse(cx, cy, size * rr, size * rr * 0.32, 0, 0, 7); ctx.stroke();
    }
    orbit(false);
    // ③ 몸 뒤 후광 — 천천히 숨쉰다
    // 후광·빛줄기는 '겹쳐 밝히기'(lighter) — 색이 배경 위에 더해져 어두운 지역에서 빛나 보인다.
    // 한 가지 색으로만 그렸더니 같은 색 배경(보랏빛 늪 + 보라 단계)에서 통째로 묻혔다.
    ctx.globalCompositeOperation = 'lighter';
    if (tier >= 3) {
      const pulse = 0.82 + 0.18 * Math.sin(t * 2.2);
      const r = size * 1.05 * pulse;
      const h = ctx.createRadialGradient(cx, mid, 0, cx, mid, r);
      h.addColorStop(0, tierRGBA(tier, 0.55 * strength));
      h.addColorStop(0.5, tierRGBA(tier, 0.24 * strength));
      h.addColorStop(1, tierRGBA(tier, 0));
      ctx.fillStyle = h;
      ctx.beginPath(); ctx.arc(cx, mid, r, 0, 7); ctx.fill();
    }
    // ④ 빛줄기 — 몸 뒤에서 천천히 돈다
    if (tier >= 4) {
      ctx.translate(cx, mid);
      ctx.rotate(t * 0.45);
      const n = 12, len = size * 1.5;
      for (let i = 0; i < n; i++) {
        ctx.rotate(6.2832 / n);
        const g2 = ctx.createLinearGradient(0, 0, len, 0);
        const sh = i * (360 / n);                     // 무지개 단계: 줄마다 색이 다르다
        g2.addColorStop(0, tierRGBA(tier, 0.2 * strength, sh));
        g2.addColorStop(0.42, tierRGBA(tier, 0.55 * strength, sh));
        g2.addColorStop(1, tierRGBA(tier, 0, sh));
        ctx.fillStyle = g2;
        const w = size * (i % 2 ? 0.07 : 0.11);
        ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(len, -w); ctx.lineTo(len, w); ctx.closePath(); ctx.fill();
      }
    }
  } else {
    orbit(true);
    // ② 떠오르는 빛가루 — 발밑에서 머리 위로 올라가며 사라진다
    if (tier >= 2) {
      const n = Math.round((6 + tier * 3) * (0.5 + strength * 0.5));
      ctx.shadowColor = glowCol;
      ctx.shadowBlur = 8;
      for (let i = 0; i < n; i++) {
        const u = (t * 0.42 + i * 0.618) % 1;
        const x = cx + Math.sin(i * 2.3 + t * 1.3) * size * 0.5;
        const y = cy - u * size * 1.35;
        ctx.fillStyle = tierRGBA(tier, Math.min(1, Math.sin(u * Math.PI) * 1.1 * strength));
        ctx.beginPath(); ctx.arc(x, y, 2 + (i % 3) * 0.9, 0, 7); ctx.fill();
      }
      ctx.shadowBlur = 0;
    }
    // ⑤ 최고 단계 — 머리 위 별
    if (tier >= 5) {
      ctx.globalAlpha = strength;
      ctx.font = Math.round(size * 0.3) + 'px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif';
      ctx.textAlign = 'center';
      ctx.shadowColor = tierRGBA(5, 1); ctx.shadowBlur = 8;
      ctx.fillStyle = tierRGBA(5, 1);
      ctx.fillText('✦', cx, cy - size * 1.05 + Math.sin(t * 2.4) * 2);
    }
  }
  ctx.restore();
}

// ── 환경 입자 ── 배경이 흐르기만 하고 그 안엔 아무것도 안 움직이고 있었다.
// 레퍼런스는 fx_dust·fx_autumn_leaf·fx_cloud 같은 걸 상시 띄운다. 지역마다 색과
// 종류만 바꿔(balance.json 의 zones.list[].amb) 같은 코드로 돌린다.
const AMB_N = 18;
let ambZone = '', amb = [];
function ambTick(dt, zone) {
  if (ambZone !== zone) {                 // 지역이 바뀌면 통째로 새로 뿌린다
    ambZone = zone;
    amb = Array.from({ length: AMB_N }, () => ({
      x: Math.random(), y: Math.random(), r: 0.5 + Math.random() * 1.6,
      vx: -0.004 - Math.random() * 0.012, vy: (Math.random() - 0.5) * 0.006,
      ph: Math.random() * 6.28, sp: 0.6 + Math.random() * 1.6,
    }));
  }
  const cfg = (B.zones.list.find(z => z.key === zone) || {}).amb;
  if (!cfg) return;
  const kind = cfg.kind;
  ctx.save();
  ctx.fillStyle = cfg.color;
  for (const p of amb) {
    // 눈·재는 떨어지고 나머지는 옆으로 흐른다
    const fall = kind === 'snow' || kind === 'leaf' ? 0.016 : kind === 'ember' ? -0.022 : 0;
    p.x += p.vx * dt * 60 * 0.016;
    p.y += (p.vy + fall) * dt * 60 * 0.016;
    p.ph += dt * p.sp;
    if (p.x < -0.05) { p.x = 1.05; p.y = Math.random(); }
    if (p.y < -0.05) p.y = 1.05;
    if (p.y > 1.05) p.y = -0.05;
    const px = (p.x + Math.sin(p.ph) * 0.012) * W;
    const py = p.y * H * GROUND * 1.25;           // 지면 아래로는 안 내려간다
    ctx.globalAlpha = (kind === 'ember' ? 0.75 : 0.42) * (0.6 + 0.4 * Math.sin(p.ph * 1.3));
    if (kind === 'leaf') {                         // 잎 — 길쭉하게 회전
      ctx.save(); ctx.translate(px, py); ctx.rotate(p.ph);
      ctx.fillRect(-p.r * 2, -p.r * 0.7, p.r * 4, p.r * 1.4);
      ctx.restore();
    } else {
      ctx.beginPath(); ctx.arc(px, py, p.r, 0, 7); ctx.fill();
    }
  }
  ctx.restore();
}

// 적 인덱스 → 화면 좌표. 매 프레임 적을 그리며 채우고, 투사체·파편이 그대로 쓴다.
// 숫자 연출은 예전처럼 인덱스 근사 위치를 쓰지만 투사체는 실제로 맞아야 해서 좌표가 필요하다.
const foePos = [];
// ── 프레임 고르기 (애니 1차: 대기 2장 · 공격 3장) ──
// 대기 둘째 장은 눈 감기·숨 들이쉼이라 **가끔** 보여 준다. 0.5초씩 번갈았더니 계속 깜빡이는
// 것처럼 보였다. 캐릭터마다 주기(2.4~3.4초)와 박자를 어긋내 무리가 한꺼번에 눈을 감지 않게 한다.
const blinkFrame = ph => {
  const P = 2.4 + (Math.abs(Math.sin(ph * 12.9898)) % 1);
  return ((t + ph * 7.3) % P) < 0.32 ? 1 : 0;
};
// 공격 3장 = 준비 · 타격 · 마무리. u 는 공격 동작 진행도 0 → 1. 1장뿐이면 늘 타격(0번)
const atkFrame = (n, u) => (n >= 3 ? (u < 0.28 ? 0 : u < 0.66 ? 1 : 2) : 0);
// 화면 전용 잔재 — 쓰러져 날아가는 몸 · 별가루. 전투 상태에 쓰지 않는다.
let corpses = [], sparks = [];
let leadDx = 0;                 // 이번 프레임 리드의 가로 이동(런지·강타 돌진). 강타 투사체의 출발점
function launchCorpse(hero, x, y, h, idx) {
  const img = pick('hero', hero.key, 'hit', idx) || pick('hero', hero.key, 'idle', idx);
  corpses.push({
    img, box: boxOf('hero', hero.key), x, y, h,
    vx: W * (0.5 + Math.random() * 0.35), vy: -H * (0.42 + Math.random() * 0.22),
    rot: 0, vr: 7 + Math.random() * 6, life: 0.7, max: 0.7,
  });
  if (corpses.length > 18) corpses.shift();      // 물량전 — 병사가 연달아 날아간다
  const cols = ['#ffe27a', '#ffffff', '#ffb36b'];
  for (let i = 0; i < 9; i++) {
    const a = Math.random() * 6.2832, v = 60 + Math.random() * 120;
    sparks.push({ x, y: y - h * 0.5, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 40,
      r: 1.3 + Math.random() * 1.5, col: cols[i % 3], life: 0.35 + Math.random() * 0.25 });
  }
  if (sparks.length > 90) sparks.splice(0, sparks.length - 90);
}

/**
 * 적이 날리는 한 발. 용사마다 색·모양이 다르다(balance.json roster.heroes[].atk).
 * 내 투사체(drawBolt)와 모양 집합이 다르다 — 화살·바위·쐐기처럼 "맞는 쪽" 이 읽히게.
 */
function drawFoeBolt(x, y, u, b, size) {
  // 내 투사체(0.085)보다 크게 잡는다. 처음엔 0.075 로 뒀더니 반지름이 2.7px 이라
  // 캔버스 픽셀을 세야 보일 정도였다 — 적 공격은 "맞고 있다" 가 읽혀야 한다.
  const r = size * 0.14;
  ctx.save();
  // 꼬리 — 지나온 쪽(적 방향, 오른쪽)으로 길게 늘어뜨린다
  ctx.globalAlpha = 0.32;
  ctx.strokeStyle = b.color;
  ctx.lineWidth = r * 1.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x + r * 4.2, y - r * 0.5);
  ctx.lineTo(x, y);
  ctx.stroke();
  ctx.globalAlpha = 1;
  ctx.shadowColor = b.color;      // 발광 — 배경이 어두운 지역에서도 선이 산다
  ctx.shadowBlur = r * 2.2;
  ctx.fillStyle = b.color;
  ctx.beginPath();
  if (b.shape === 'arrow') {
    ctx.moveTo(x - r * 1.6, y); ctx.lineTo(x + r, y - r * 0.7); ctx.lineTo(x + r, y + r * 0.7);
  } else if (b.shape === 'rock') {
    ctx.moveTo(x - r, y - r * 0.6); ctx.lineTo(x + r * 0.2, y - r);
    ctx.lineTo(x + r, y + r * 0.3); ctx.lineTo(x - r * 0.3, y + r);
  } else if (b.shape === 'wedge') {
    ctx.moveTo(x - r * 1.4, y); ctx.lineTo(x + r, y - r); ctx.lineTo(x + r * 0.3, y); ctx.lineTo(x + r, y + r);
  } else if (b.shape === 'shard') {
    ctx.moveTo(x - r * 1.3, y); ctx.lineTo(x, y - r * 0.8); ctx.lineTo(x + r * 1.1, y); ctx.lineTo(x, y + r * 0.8);
  } else {
    ctx.arc(x, y, r, 0, 7);
  }
  ctx.fill();
  // 광선(지원형)은 가늘게 빛나는 선으로 — 때리는 게 아니라 "채워 준다" 로 읽혀야 한다
  if (b.type === 'beam') {
    ctx.globalAlpha = 0.5 * (1 - u);
    ctx.strokeStyle = b.color;
    ctx.lineWidth = r * 0.5;
    ctx.beginPath(); ctx.arc(x, y, r * 2.1, 0, 7); ctx.stroke();
  }
  ctx.restore();
}

/** 투사체 한 발. 모양은 리드 몬스터의 bolt.shape, 색은 bolt.color (balance.json). */
function drawBolt(x, y, u, b, size) {
  const mon = B.roster.monsters.find(m => m.key === S.mon);
  const col = mon?.bolt?.color || '#9ae6b4';
  const shape = mon?.bolt?.shape || 'orb';
  const r = size * (b.heavy ? 0.15 : b.crit ? 0.11 : 0.085);
  // 꼬리 — 지나온 쪽으로 옅게 늘어뜨린다. 점 하나만 날면 너무 빈약하다.
  ctx.save();
  ctx.globalAlpha = 0.3;
  ctx.strokeStyle = col;
  ctx.lineWidth = r * 1.1;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x - r * 2.6, y + r * 0.5);
  ctx.lineTo(x, y);
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.fillStyle = col;
  ctx.shadowColor = col;
  ctx.shadowBlur = b.heavy ? 18 : b.crit ? 12 : 6;
  if (shape === 'wedge') {                 // 쐐기 — 날아가는 방향으로 뾰족하게
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.moveTo(r * 1.5, 0); ctx.lineTo(-r, -r * 0.8); ctx.lineTo(-r * 0.4, 0); ctx.lineTo(-r, r * 0.8);
    ctx.closePath(); ctx.fill();
  } else if (shape === 'shard') {          // 조각 — 회전하는 마름모
    ctx.translate(x, y);
    ctx.rotate(b.ph + u * 9);
    ctx.beginPath();
    ctx.moveTo(0, -r * 1.3); ctx.lineTo(r * 0.8, 0); ctx.lineTo(0, r * 1.3); ctx.lineTo(-r * 0.8, 0);
    ctx.closePath(); ctx.fill();
  } else if (shape === 'coin') {           // 금화 — 납작하게 돌아간다
    ctx.translate(x, y);
    ctx.scale(Math.abs(Math.cos(b.ph + u * 11)) * 0.8 + 0.2, 1);
    ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill();
    ctx.strokeStyle = '#b07d10'; ctx.lineWidth = 1.5; ctx.stroke();
  } else {                                  // orb
    ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
    ctx.globalAlpha = 0.5; ctx.beginPath(); ctx.arc(x, y, r * 1.5, 0, 7); ctx.fill();
  }
  ctx.restore();
}

export function render(dt) {
  if (!ctx || !W || !H) return;
  t += dt;

  ctx.save();
  if (R.shake > 0) {
    const s = R.shake * 14;
    ctx.translate((Math.random() - 0.5) * s, (Math.random() - 0.5) * s);
  }
  allyUnits = [];                   // 이번 프레임의 사격 주체를 다시 모은다
  drawBG(dt);

  const feet = laneY(0.45);          // 리드가 서는 깊이
  const base = Math.min(W, H);
  drawSky(base);                     // 뽑기 동료 — 땅이 꽉 차서 하늘에 띄운다
  // 몬스터는 내용에 딱 맞게 잘라낸 크롭이고 용사 PNG 는 128x128 에 여백이 많다.
  // 같은 높이로 그리면 몬스터가 거인처럼 보여서, 보이는 크기가 맞도록 따로 잡는다.
  // 몬스터 크롭은 여백이 없고 용사 PNG 는 여백이 커서, 같은 기준으로는 몬스터가 커 보인다
  // 이제 둘 다 "보이는 높이" 라 같은 기준으로 비교된다
  // 영상 기준: 캐릭터는 전투 영역에서 작게, 서로 가깝게 선다
  // 작게. 0.20 일 때는 캐릭터 대여섯이 화면을 꽉 채워 전장이 보이지 않았다.
  // 잡몹은 작게 흩고 **보스만 크게** — 보스가 "사건" 으로 보여야 한다.
  const pH = base * 0.125 * laneS(0.45);
  const eH = base * (R.boss ? 0.32 : 0.11);

  // ── 동료 ──
  // 피해는 더하지 않는다. comp 배너의 DPS 기여는 이미 계산에 들어 있고
  // 여기서는 그 수치에 몸만 준다(companions.js 주석 참고).
  //
  // 전부 리드보다 먼저 그렸더니 리드 가까이 선 동료가 통째로 가려졌다.
  // dy 로 앞뒤를 갈라 뒷줄은 리드 전에, 앞줄은 리드 뒤에 그린다 — 그래야
  // 겹침이 "가림" 이 아니라 "거리감" 으로 읽힌다.
  const ATK_DUR = 0.25;
  const elapsed = ATK_DUR - Math.max(0, R.atkAnimT);         // 0 → 0.25
  const comps = activeCompanions();
  const drawComp = c => {
    const e = (elapsed - c.delay) / ATK_DUR;
    const lunge = e > 0 && e < 1 ? Math.sin(e * Math.PI) : 0;
    const h = base * 0.125 * c.s * laneS(c.d) * tierScale(c.tier || 0);
    const cx = W * (0.30 + c.dx);
    const cy = laneY(c.d) + Math.sin(t * 3 + c.phase) * h * 0.025;
    // 오라는 은은하게(0.45) — 여섯이 다 진하면 바닥이 빛밭이 되고 누가 주인공인지 흐려진다
    drawTier(cx, cy, h, c.tier || 0, 0.45, 'back');
    // 숨쉬기 — 그림이 1장이라 가만히 있으면 멈춘 사진처럼 보였다. 저마다 박자를 어긋낸다
    const br = Math.sin(t * 2.6 + c.phase) * 0.026;
    const opt = { dx: lunge * W * 0.03, sx: (1 + lunge * 0.08) * (1 - br * 0.6), sy: (1 - lunge * 0.06) * (1 + br), alpha: 0.92,
      glow: c.tier ? tierRGBA(c.tier, 0.7) : null, glowBlur: h * 0.06 };   // 리드보다 옅게
    // 지면 동료도 제 무기로 쏜다 — 살짝 내지르기만 해서 가만히 있는 것처럼 보였다
    allyUnits.push({ px: cx + h * 0.3, py: cy - h * 0.55, sz: h * 0.1, w: c.bolt });
    const own = compImage(c.id);
    if (own) drawSprite(own, cx, cy, h, boxOf('comp', c.id), opt);
    // 동료도 자기 레벨의 진화 모습으로 선다 — 수집한 몬스터를 키우는 보람이 전장에 보여야 한다
    else {
      // 내지를 때는 공격 3장, 평소에는 대기(가끔 눈 감기). 진화 단계에 공격 프레임이 1장뿐이면 대기로 둔다
      const pre = evoPrefix('mon', c.sprite, c.tier || 0);
      const nA = frameCount('mon', c.sprite, 'attack', pre), nI = frameCount('mon', c.sprite, 'idle', pre);
      const img = lunge > 0 && nA >= 3
        ? pick('mon', c.sprite, 'attack', atkFrame(nA, e), c.tier || 0)
        : pick('mon', c.sprite, 'idle', nI > 1 ? blinkFrame(c.phase) : 0, c.tier || 0);
      drawSprite(img, cx, cy, h, boxOf('mon', c.sprite), opt);
    }
    drawTier(cx, cy, h, c.tier || 0, 0.45, 'front');
  };
  const LEAD_D = 0.45;
  for (const c of comps) if (c.d <= LEAD_D) drawComp(c);      // 리드보다 뒤

  // ── 플레이어 (몬스터) — 프레임이 1장이라 변형으로 연출 ──
  // 포즈 그림이 있으면 그걸 쓴다(슬라임은 idle/attack/hit/dead 4장). 없으면 idle 로
  // 폴백하고 아래 변형으로 흉내낸다 — pick() 이 알아서 돌려준다.
  const pose = R.atkAnimT > 0 ? 'attack' : R.pHitT > 0 ? 'hit' : 'idle';
  // 리드도 레벨(마일스톤 티어)에 따라 겉모습이 바뀐다. 그림이 없으면 pick() 이 기본으로 내려준다
  const leadTier = monTier(S.mon);
  const leadPre = evoPrefix('mon', S.mon, leadTier);
  const nPose = frameCount('mon', S.mon, pose, leadPre);
  // 공격은 준비 → 타격 → 마무리, 대기는 가끔 눈 감기
  const fi = pose === 'attack' ? atkFrame(nPose, 1 - Math.max(0, R.atkAnimT) / (R.atkAnimMax || 0.25))
    : pose === 'idle' && nPose > 1 ? blinkFrame(0.13) : 0;
  const pImg = pick('mon', S.mon, pose, fi, leadTier);
  const hasPose = nPose > 0;
  const atk = Math.max(0, R.atkAnimT) / 0.25;               // 1 → 0
  const lungePhase = Math.sin((1 - atk) * Math.PI);          // 0 → 1 → 0
  // 포즈 그림이 이미 런지를 그리고 있으면 변형을 약하게 준다 — 둘 다 세게 주면 과장된다
  const k = hasPose && pose !== 'idle' ? 0.35 : 1;
  const bob = Math.sin(t * 3) * pH * 0.02;
  // 티어마다 3% 씩 커지고 표식이 붙는다 — **크기 변화는 여기가 전담한다**.
  // 진화 그림은 캔버스 안에서 같은 크기로 모습만 바꾼다(sprites.js EVO_OF_TIER 주석).
  const pHt = pH * tierScale(leadTier);
  // 강타 — 적 쪽으로 돌진했다 돌아온다. 잔상 셋이 뒤따른다(combat.js HEAVY_EVERY)
  const hv = R.heavyT > 0 ? 1 - R.heavyT / HEAVY_SEC : -1;          // 0 → 1
  const dash = hv >= 0 ? Math.sin(Math.min(1, hv) * Math.PI) : 0;    // 0 → 1 → 0
  leadDx = dash > 0 ? dash * W * 0.15 : lungePhase * W * 0.05 * k;
  // 숨쉬기 — 가만히 있을 때만. 공격 중에는 런지 변형이 몸짓을 맡는다
  const br = pose === 'idle' && dash === 0 ? Math.sin(t * 2.6) * 0.028 : 0;
  const leadBox = boxOf('mon', S.mon);
  if (dash > 0.08) {
    for (let g = 3; g >= 1; g--) {
      drawSprite(pImg, W * 0.30, feet + bob, pHt, leadBox, {
        dx: leadDx - g * W * 0.04 * dash, alpha: (0.34 / g) * dash, shadow: false,
      });
    }
  }
  drawTier(W * 0.30 + leadDx, feet, pHt, leadTier, 1, 'back');
  drawSprite(pImg, W * 0.30, feet + bob, pHt, leadBox, {
    dx: leadDx,
    sx: (1 + lungePhase * 0.1 * k + dash * 0.12) * (1 - br * 0.6),
    sy: (1 - lungePhase * 0.08 * k - dash * 0.07) * (1 + br),
    ring: ALLY,
    // Lv.10 부터 몸 윤곽이 단계 색으로 빛난다 — 발밑 연출만으로는 Lv.0 과 구별이 안 됐다
    glow: leadTier ? tierRGBA(leadTier, 0.95) : null,
    glowBlur: pHt * (0.07 + leadTier * 0.012),
  });
  drawTier(W * 0.30 + leadDx, feet, pHt, leadTier, 1, 'front');
  for (const c of comps) if (c.d > LEAD_D) drawComp(c);      // 리드보다 앞 — 카메라에 가깝다

  const pbw = W * 0.22;
  const hpFrac = R.LhpMax > L0 ? ratio(R.Lhp, R.LhpMax) : 0;
  bar(W * 0.30 - pbw / 2, feet - pH - 20, pbw, 8, hpFrac, hpFrac < 0.3 ? '#ff6b6b' : '#4ade80');
  // 배경이 밝으면(설원·풀밭) 글자가 묻힌다 — 피해 숫자와 같이 어두운 외곽선을 깐다
  ctx.textAlign = 'center';
  ctx.strokeStyle = 'rgba(12,18,34,.8)';
  ctx.lineWidth = 3;
  const me = B.roster.monsters.find(m => m.key === S.mon);
  const nameY = feet - pH - 38, hpY = feet - pH - 26;
  ctx.font = '800 12px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif';
  ctx.strokeText((me ? me.name : tr('rd.monster')), W * 0.30, nameY);
  ctx.fillStyle = ALLY;
  ctx.fillText((me ? me.name : tr('rd.monster')), W * 0.30, nameY);
  ctx.font = '600 10px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif';
  ctx.strokeText('HP ' + fmt(R.Lhp), W * 0.30, hpY);
  ctx.fillStyle = '#cfdcf2';
  ctx.fillText('HP ' + fmt(R.Lhp), W * 0.30, hpY);

  // ── 파워 업 (combat.powerPulse) ── 리드 위로 빛기둥 · 올라가는 화살표 · 한 줄. 1.8초.
  // 자동 강화가 조용히 사던 걸 "방금 세졌다" 로 보여 준다. 수치는 아무것도 바꾸지 않는다.
  if (R.powerUp && R.powerUp.t > 0) {
    const pu = R.powerUp, u = 1 - pu.t / 1.8;              // 0 → 1
    const px = W * 0.30, a = Math.min(1, pu.t * 2.2);
    ctx.save();
    // 빛기둥 — 처음 0.3초에 솟고 서서히 옅어진다
    const colH = pH * 2.2 * Math.min(1, u * 3.5);
    const g = ctx.createLinearGradient(0, feet, 0, feet - colH);
    g.addColorStop(0, `rgba(255,230,120,${0.45 * a})`);
    g.addColorStop(1, 'rgba(255,230,120,0)');
    ctx.fillStyle = g;
    ctx.fillRect(px - pH * 0.42, feet - colH, pH * 0.84, colH);
    // 화살표 셋이 차례로 올라간다
    ctx.fillStyle = `rgba(255,236,140,${a})`;
    for (let k = 0; k < 3; k++) {
      const v = (u * 1.6 + k * 0.28) % 1;
      const ax = px + (k - 1) * pH * 0.3, ay = feet - pH * 0.3 - v * pH * 1.3, s2 = pH * 0.09;
      ctx.globalAlpha = a * (1 - v);
      ctx.beginPath(); ctx.moveTo(ax, ay - s2); ctx.lineTo(ax + s2, ay); ctx.lineTo(ax - s2, ay); ctx.closePath(); ctx.fill();
    }
    // 한 줄 — 용사를 몇 방에 쓰러뜨리는지가 줄었으면 그걸, 아니면 퍼센트
    ctx.globalAlpha = a;
    const txt = pu.from >= 2 && pu.from <= 99 && pu.to < pu.from
      ? tr('pw.hits', { a: pu.from, b: pu.to }) : tr('pw.pct', { p: pu.pct });
    ctx.font = '900 14px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif';
    ctx.textAlign = 'center';
    ctx.strokeStyle = 'rgba(40,24,0,.85)'; ctx.lineWidth = 3.5;
    // 연쇄 수(feet−pH−56, 최대 22px) 위 한 줄 — 물량전에선 연쇄가 거의 늘 떠 있어서 같은 자리면 겹친다(실측 화면)
    const ty = feet - pH - 86 - u * 12;
    ctx.strokeText(txt, px, ty);
    ctx.fillStyle = '#ffe680';
    ctx.fillText(txt, px, ty);
    ctx.restore();
  }

  // ── 적 (용사) — 프레임 애니 + 피격 시 밀림 ──
  // 한 기마다 용사가 다르다(combat.spawnWave 가 e.hero 를 심는다). 구세이브로 들어오면
  // e.hero 가 없으므로 예전처럼 구역 용사로 폴백한다.
  const lead = heroAt(R.stage);
  // 쓰러지는 중인 적도 그린다 — dead 포즈가 끝나야 사라진다.
  // 레인은 **R.enemies 안의 제자리 번호**로 고른다. 살아있는 것만 세서 고르면
  // 하나가 죽을 때마다 남은 적들이 레인을 갈아타며 툭 튄다.
  // ── 물량전 진형 ── 병사(minion)는 앞 두 줄에 셋씩(SWARM.shown 기), 나머지는 화면 밖에서 줄 서 있다가
  // 앞이 쓰러지면 달려 들어온다. 용사는 병사 뒤에 섰다가 병사가 다 쓰러지면 **앞으로 나선다**.
  // 자리는 목표로 정하고 실제 위치(e._x · e._d)는 그쪽으로 미끄러지게 한다 — 쓰러질 때마다 툭툭 튀지 않게.
  // 처음 그려질 때는 화면 밖(오른쪽)에서 출발하므로 웨이브 입장 연출도 이걸로 된다.
  const shown = [];
  const SW = B.stage.swarm || {};
  const shownMin = SW.shown || 6;
  let nHero = 0, minAlive = 0;
  for (const e of R.enemies) { if (!e.minion) nHero++; else if (e.Lhp > L0) minAlive++; }
  let hi = 0, mr = 0;
  const slide = Math.min(1, dt * 7);
  R.enemies.forEach((e, idx) => {
    const alive = e.Lhp > L0;
    const myHi = e.minion ? -1 : hi++;
    const myR = e.minion && alive ? mr++ : -1;
    if (!(alive || e.deadT > 0)) return;
    let d, x;
    if (R.boss) { d = 0.5; x = W * 0.66; }
    else if (e.minion) {
      if (!alive) { if (e._x === undefined) return; d = e._d; x = e._x; }   // 쓰러지는 중 — 그 자리에서
      else if (myR >= shownMin) { e._x = undefined; return; }             // 줄 서서 기다린다 (화면 밖)
      else {
        d = myR % 2 ? 0.30 : 0.66;
        x = W * (0.465 + Math.floor(myR / 2) * 0.062 + (myR % 2) * 0.03);
      }
    } else {
      d = nHero > 1 && myHi === nHero - 1 ? REAR_LANE : FOE_LANES[myHi % FOE_LANES.length];
      // 순번 = 진형 순서(spawnWave 가 근접 < 궁수 < 마법사 < 백마법사로 정렬). 앞에서 뒤로 한 칸씩 물러선다.
      // 예전엔 idx % 3 이라 4번째가 맨 앞 칸으로 돌아와 백마법사가 앞에 서기도 했다.
      x = minAlive
        ? W * (0.67 + Math.min(myHi, 3) * 0.072 + (d - 0.5) * 0.04)        // 병사 뒤에서 지켜본다
        : W * (0.56 + Math.min(myHi, 3) * 0.095 + (d - 0.5) * 0.05);       // 병사가 쓰러지면 앞으로
    }
    if (e._x === undefined) { e._x = x + W * 0.55; e._d = d; }            // 화면 밖에서 달려 들어온다
    // 기병(돌진)은 들어올 때 세 배 빠르게 — 들어오자마자 먼저 친다(combat)
    const sl = !e.minion && e.hero?.trait?.type === 'charge' ? Math.min(1, slide * 3) : slide;
    if (alive) { e._x += (x - e._x) * sl; e._d += (d - e._d) * sl; }
    shown.push({ e, idx, d: e._d, x: e._x });
  });
  shown.sort((a, b) => a.d - b.d);        // 뒤에 있는 것부터 그린다

  // 보스 발밑 오라 — 상시 맥동한다. 보스가 "큰 적" 이 아니라 "보스" 로 읽히게 한다.
  if (R.boss && shown.length) {
    const d0 = shown[0].d, bx = shown[0].x, by = laneY(d0);
    const pulse = 0.72 + 0.28 * Math.sin(t * 4.2);
    const rw = eH * 0.72 * pulse, rh = rw * 0.3;
    ctx.save();
    const g = ctx.createRadialGradient(bx, by, 0, bx, by, rw);
    const hot = enrage() > 1;                       // 광폭화하면 붉게 달아오른다
    g.addColorStop(0, hot ? 'rgba(255,90,60,.55)' : 'rgba(255,190,80,.45)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.ellipse(bx, by, rw, rh, 0, 0, 7); ctx.fill();
    ctx.restore();
  }

  // 웨이브가 막 시작했으면 화면 밖에서 달려 들어온다.
  // 적 4기를 쓸어도 다음 무리가 조용히 나타나서 "한 무리를 끝냈다" 가 없었다.
  // 뒤쪽 레인일수록 조금 늦게 들어와 한 덩어리로 안 보인다.
  // (입장은 위 진형 계산의 '화면 밖에서 미끄러져 들어오기' 가 맡는다)
  for (const { e, idx, d, x: ex } of shown) {
    const ey = laneY(d);
    // 병사는 작게 — 용사가 누구인지 묻히지 않게. 황금 병사는 조금 크게 + 금빛(아래 glow) — 멀리서도 눈에 띄어야 '노려볼' 맛이 난다
    const h = eH * laneS(d) * (e.minion ? (SW.scale || 0.62) * (e.golden ? 1.18 : 1) : 1);
    const eb = Math.sin(t * 2.4 + e.ph) * h * 0.015;
    const hit = e.hitT > 0 ? e.hitT / 0.12 : 0;
    const dying = e.deadT > 0 ? e.deadT / (B.combatFx?.deathSec || 0.32) : 0;
    foePos[idx] = { x: ex, y: ey - h * 0.55 };   // 투사체·파편이 겨눌 몸통 가운데
    // flip 을 쓰지 않는다 — 용사 그림이 이미 왼쪽(우리 쪽)을 보게 그려져 있다.
    // 뒤집으면 무기와 장식이 반대로 가고 기사의 방패가 바깥쪽으로 돌아간다.
    // 공격 포즈도 **적마다** 다르다 — 예전엔 그룹 타이머라 전원이 동시에 휘둘렀다
    const fPose = dying > 0 ? 'dead' : hit > 0 ? 'hit' : e.aPose > 0 ? 'attack' : 'idle';
    const hero = e.hero || lead;
    // 잡몹은 쓰러지는 순간 **날아간다** — 그 자리에서 옅어지기만 하면 처치가 안 시원하다.
    // 몸은 화면 전용 목록(corpses)이 넘겨받아 그리므로 전투 상태·웨이브 진행과 무관하다.
    if (dying > 0 && !R.boss) {
      if (!e._flown) { e._flown = true; launchCorpse(hero, ex, ey + eb, h, idx); }
      continue;
    }
    const kb = e.kbT > 0 ? Math.sin((e.kbT / 0.26) * Math.PI) : 0;   // 강타에 밀렸다 돌아온다
    // 황금 병사 — 발밑 금빛 웅덩이 + 위로 오르는 반짝임. 몸빛(glow)만으론 작은 그림이라 묻혔다(실측 화면)
    if (e.golden && dying <= 0) {
      const pulse = 0.75 + 0.25 * Math.sin(t * 6 + e.ph);
      ctx.save();
      const gr = ctx.createRadialGradient(ex, ey, 0, ex, ey, h * 0.9);
      gr.addColorStop(0, `rgba(255,220,90,${0.55 * pulse})`);
      gr.addColorStop(1, 'rgba(255,200,60,0)');
      ctx.fillStyle = gr;
      ctx.beginPath(); ctx.ellipse(ex, ey, h * 0.9, h * 0.32, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#fff3b0';
      for (let k = 0; k < 3; k++) {
        const u = ((t * 0.9 + k / 3 + e.ph) % 1);
        ctx.globalAlpha = (1 - u) * 0.9;
        ctx.beginPath(); ctx.arc(ex + Math.sin(k * 2.1 + t * 2) * h * 0.3, ey - u * h * 1.1, 1.6 + (1 - u) * 1.4, 0, 7); ctx.fill();
      }
      // 머리 위 돈주머니 — 작은 병사 무리 속에서 '저놈이다' 가 한눈에 보이게
      ctx.globalAlpha = 1;
      ctx.font = `${Math.round(h * 0.42)}px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('💰', ex, ey - h * 1.08 + Math.sin(t * 5 + e.ph) * h * 0.05);
      ctx.restore();
    }
    if (dying > 0) ctx.globalAlpha = Math.max(0, dying);   // 쓰러지며 옅어진다
    // 프레임: 공격은 포즈 진행도로 준비 → 타격 → 마무리, 대기는 가끔 눈 감기. 예전엔 초당 7장으로
    // 돌렸는데 대기 2장을 그렇게 돌리면 깜빡거린다
    const nH = frameCount('hero', hero.key, fPose);
    const fiH = fPose === 'attack' ? atkFrame(nH, 1 - Math.max(0, e.aPose) / FOE_POSE)
      : fPose === 'idle' && nH > 1 ? blinkFrame(e.ph) : 0;
    drawSprite(pick('hero', hero.key, fPose, fiH), ex, ey + eb, h, boxOf('hero', hero.key), {
      dx: hit * 7 + kb * W * 0.05 + (1 - dying) * (dying > 0 ? 14 : 0),    // 맞은 쪽으로 밀리며 쓰러진다
      sx: 1 + hit * 0.06,
      ring: dying > 0 ? null : FOE,
      glow: e.windT > 0 ? `rgba(255,60,60,${0.6 + 0.4 * Math.sin(t * 18)})`
        : e.golden ? `rgba(255,214,70,${0.75 + 0.25 * Math.sin(t * 7)})`
        : guardOn(e) ? 'rgba(120,200,255,.9)' : null,
      glowBlur: e.windT > 0 ? h * 0.5 : e.golden ? h * 0.7 : guardOn(e) ? h * 0.35 : 0,
    });
    // ── 힘을 모은다 (보스 큰 공격 · 대포 장전) ── 발밑 붉은 고리가 조여 들고 머리 위에 '!'. 이때 스킬을 직접 누르면 끊긴다
    if (e.windT > 0 && dying <= 0) {
      const wind = e.shellCd !== undefined ? e.hero.trait.wind : (B.stage.bossHeavy?.wind || 1.6);
      const u = 1 - e.windT / wind;                   // 0 → 1
      ctx.save();
      ctx.strokeStyle = `rgba(255,70,70,${0.5 + 0.5 * u})`;
      ctx.lineWidth = 2 + u * 3;
      const rr = h * (0.95 - u * 0.55);
      ctx.beginPath(); ctx.ellipse(ex, ey, rr, rr * 0.32, 0, 0, 7); ctx.stroke();
      ctx.font = `900 ${Math.round(h * (R.boss ? 0.34 : 0.3) * (1 + 0.15 * Math.sin(t * 20)))}px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif`;
      ctx.textAlign = 'center';
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(60,0,0,.9)';
      ctx.strokeText('!', ex, ey - h * 1.12);
      ctx.fillStyle = '#ff5050';
      ctx.fillText('!', ex, ey - h * 1.12);
      ctx.restore();
    }
    // ── 방패를 들었다 ── 앞(왼쪽)에 푸른 막. 이때는 평타 · 스킬이 막힌다
    if (guardOn(e) && dying <= 0) {
      ctx.save();
      ctx.strokeStyle = 'rgba(140,210,255,.85)'; ctx.lineWidth = 3;
      ctx.fillStyle = 'rgba(120,190,255,.18)';
      ctx.beginPath(); ctx.ellipse(ex - h * 0.18, ey - h * 0.5, h * 0.42, h * 0.58, 0, Math.PI * 0.55, Math.PI * 1.45); ctx.fill(); ctx.stroke();
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    if (dying > 0) continue;              // 쓰러지는 적은 체력바를 지운다
    // 병사는 1~2방이라 바가 꽉 찬 채로 늘어서 있으면 화면이 바로 덮인다 — 맞았을 때만 가늘게
    if (e.minion) {
      if (e.Lhp < e.Lmax) bar(ex - h * 0.3, ey - h - 5, h * 0.6, 3, ratio(e.Lhp, e.Lmax), '#ff8a8a');
      continue;
    }
    const bw = h * 0.62;
    // 회복 중이면 바를 초록으로 — **올라가는 게 보여야** 힐러가 일하는 걸 안다
    bar(ex - bw / 2, ey - h - 7, bw, 4, ratio(e.Lhp, e.Lmax), e.healT > 0 ? '#5ee88a' : '#ff5a6e');
    if (e.healT > 0) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, e.healT * 2.2);
      ctx.font = '800 10px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif';
      ctx.textAlign = 'center';
      ctx.strokeStyle = 'rgba(12,18,34,.8)'; ctx.lineWidth = 2.5;
      ctx.strokeText('+', ex, ey - h - 12);
      ctx.fillStyle = '#8ef0a8';
      ctx.fillText('+', ex, ey - h - 12);
      ctx.restore();
    }
  }

  // ── 처치 · 강타 잔재 ── 화면 전용. 전투 상태를 읽기만 한다.
  for (const c of corpses) {
    c.life -= dt; c.x += c.vx * dt; c.y += c.vy * dt; c.vy += H * 2.6 * dt; c.rot += c.vr * dt;
  }
  corpses = corpses.filter(c => c.life > 0 && c.x < W + 120 && c.y < H + 120);
  for (const c of corpses) {
    drawSprite(c.img, c.x, c.y, c.h, c.box, { rot: c.rot, alpha: Math.min(1, (c.life / c.max) * 1.8), shadow: false });
  }
  for (const p of sparks) { p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 240 * dt; }
  sparks = sparks.filter(p => p.life > 0);
  ctx.save();
  for (const p of sparks) {
    ctx.globalAlpha = Math.min(1, p.life / 0.25);
    ctx.fillStyle = p.col;
    ctx.shadowColor = p.col; ctx.shadowBlur = 6;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill();
  }
  ctx.restore();
  // 강타 충격파 — 맞은 자리에서 고리가 퍼진다
  for (const r of R.rings) {
    const p = foePos[r.idx];
    if (!p) continue;
    const u = r.t / 0.45;
    ctx.save();
    ctx.globalAlpha = (1 - u) * 0.85;
    ctx.strokeStyle = '#fff3c4';
    ctx.lineWidth = 1 + (1 - u) * 4;
    ctx.beginPath(); ctx.ellipse(p.x, p.y + eH * 0.35, eH * (0.25 + u * 1.2), eH * (0.09 + u * 0.4), 0, 0, 7); ctx.stroke();
    if (u < 0.25) {
      ctx.globalAlpha = (1 - u / 0.25) * 0.7;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(p.x, p.y, eH * 0.35 * (1 - u), 0, 7); ctx.fill();
    }
    ctx.restore();
  }

  // ── 투사체 ── 리드에서 적까지 날아가고 꼬리를 남긴다.
  // 피해는 이미 끝나 있고 이건 눈에 보이는 몫만 담당한다(combat.js 참조).
  const boltFrom = { x: W * 0.30, y: feet - pH * 0.55 };
  for (const b of R.bolts) {
    const to = foePos[b.idx];
    if (!to || b.t > b.dur) continue;
    const u = Math.min(1, b.t / b.dur);
    const fx0 = b.heavy ? boltFrom.x + leadDx : boltFrom.x;      // 강타는 돌진한 자리에서 나간다
    const bx = fx0 + (to.x - fx0) * u;
    // 살짝 포물선을 그려야 '날아간다' 로 읽힌다
    const by = boltFrom.y + (to.y - boltFrom.y) * u - Math.sin(u * Math.PI) * pH * 0.30;
    drawBolt(bx, by, u, b, pH);
  }

  // ── 동료 사격 ── 지면 몬스터와 하늘 뽑기 동료가 각자 제 무기로 쏜다.
  // 수치는 전혀 건드리지 않는다 — 리드의 LDPS 가 이미 전부를 포함한다.
  let aimIdx = -1;
  for (let i = 0; i < R.enemies.length; i++) if (R.enemies[i].Lhp > L0 && foePos[i]) { aimIdx = i; break; }
  allyTick(dt, allyUnits, aimIdx >= 0 ? foePos[aimIdx] : null);
  for (const b of allyBolts) drawAllyBolt(b);

  // ── 적 공격 ── 적에서 나에게 날아온다.
  // 예전엔 적이 때려도 포즈만 바뀌었다 — 투사체도 섬광도 흔들림도 없어서
  // 맞고 있다는 걸 체력바 숫자로만 알 수 있었다. 용사마다 다른 색·모양으로 날린다.
  const meAt = { x: W * 0.30, y: feet - pH * 0.55 };
  for (const b of R.foeBolts) {
    if (b.t > b.dur) continue;
    const from = foePos[b.idx];
    if (!from) continue;
    const u = Math.min(1, b.t / b.dur);
    // 힐러 — 나를 겨누지 않는다. **아군에게** 빛이 간다.
    if (b.type === 'heal') {
      const to = foePos[b.to];
      if (!to) continue;
      ctx.save();
      ctx.globalAlpha = (1 - u) * 0.85;
      ctx.strokeStyle = b.color;
      ctx.shadowColor = b.color;
      ctx.shadowBlur = eH * 0.2;
      ctx.lineWidth = Math.max(2, eH * 0.055);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(from.x, from.y);
      // 살짝 위로 휜다 — 직선이면 공격처럼 보인다
      ctx.quadraticCurveTo((from.x + to.x) / 2, Math.min(from.y, to.y) - eH * 0.5, to.x, to.y);
      ctx.stroke();
      ctx.globalAlpha = (1 - u) * 0.6;
      ctx.fillStyle = b.color;
      ctx.beginPath(); ctx.arc(to.x, to.y, eH * 0.16 * (0.6 + u), 0, 7); ctx.fill();
      ctx.restore();
      continue;
    }
    if (b.type === 'slash') {
      // 근접 — 날아갈 게 없다. 적 앞에 베기 섬광만 그린다.
      const a = 1 - u;
      ctx.save();
      ctx.globalAlpha = a * 0.9;
      ctx.strokeStyle = b.color;
      ctx.shadowColor = b.color;
      ctx.shadowBlur = eH * 0.18;
      ctx.lineWidth = Math.max(3, eH * 0.09);
      ctx.lineCap = 'round';
      const sx = from.x - eH * 0.34, sy = from.y;
      const r = eH * 0.58;
      ctx.beginPath();
      ctx.arc(sx, sy, r, -0.9 + u * 0.7, 0.5 + u * 0.7);
      ctx.stroke();
      ctx.restore();
      continue;
    }
    const bx = from.x + (meAt.x - from.x) * u;
    const by = from.y + (meAt.y - from.y) * u - Math.sin(u * Math.PI) * pH * 0.22;
    drawFoeBolt(bx, by, u, b, pH);
  }

  // 착탄 섬광 — 막 닿은 발은 내 쪽에 한 번 터진다. 날아오기만 하고 끝나면 "맞았다" 가 약하다.
  for (const b of R.foeBolts) {
    const age = b.t - b.dur;
    if (age < 0 || age > 0.12) continue;
    const a = 1 - age / 0.12;
    ctx.save();
    ctx.globalAlpha = a * 0.7;
    const rr = pH * (0.12 + (1 - a) * 0.22);
    const g = ctx.createRadialGradient(meAt.x, meAt.y, 0, meAt.x, meAt.y, rr);
    g.addColorStop(0, b.color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(meAt.x, meAt.y, rr, 0, 7); ctx.fill();
    ctx.restore();
  }

  // ── 처치 연쇄 ── 몰아칠수록 화면이 달아오른다.
  // 전투의 1초차와 30초차가 똑같이 생긴 게 지루함의 뿌리였다 — 시간축에 변화를 준다.
  // **수치는 아무것도 안 바뀐다.** 빨리 쓰는 것 자체가 이미 보상이고 여기는 보이는 몫이다.
  if (R.chain >= CHAIN_WARM) {
    const heat = Math.min(1, (R.chain - CHAIN_WARM + 1) / 7);   // 3연속부터 10연속까지 차오른다
    const fade = Math.min(1, R.chainT / 0.6);                   // 끊기면 빠르게 식는다
    const a = heat * fade;
    ctx.save();
    const g = ctx.createRadialGradient(W / 2, H * 0.62, Math.min(W, H) * 0.3,
                                       W / 2, H * 0.62, Math.max(W, H) * 0.72);
    g.addColorStop(0, 'rgba(255,170,60,0)');
    g.addColorStop(1, `rgba(255,150,40,${(a * 0.30).toFixed(3)})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    // 연쇄 수 — 리드 위에 뜬다. 숫자가 없으면 "뭔가 밝아졌다" 로만 읽힌다.
    ctx.globalAlpha = Math.min(1, fade * 1.2);
    ctx.textAlign = 'center';
    ctx.font = `800 ${Math.round(13 + heat * 9)}px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif`;
    ctx.strokeStyle = 'rgba(40,16,4,.85)'; ctx.lineWidth = 3;
    // 이름표(feet-pH-38)·HP(feet-pH-26) 위로 올린다 — 겹치면 둘 다 안 읽힌다
    const cy = feet - pH - 56;
    ctx.strokeText(tr('rd.chain', { n: R.chain }), W * 0.30, cy);
    ctx.fillStyle = heat > 0.6 ? '#ffd34d' : '#ffb04a';
    ctx.fillText(tr('rd.chain', { n: R.chain }), W * 0.30, cy);
    ctx.restore();
  }

  // ── 낮은 체력 ── 가장자리가 붉게 맥박친다. 낮을수록 빠르고 짙다.
  // 체력바 색만으로는 "곧 죽는다" 가 안 읽혔다 — 관문이 생겨 죽음이 실재하게 된 뒤로는 특히.
  if (hpFrac > 0 && hpFrac < DANGER_AT) {
    const deep = 1 - hpFrac / DANGER_AT;                 // 0(30%) → 1(0%)
    const beat = 0.6 + 0.4 * Math.sin(t * (6 + deep * 9));
    const a = (0.12 + deep * 0.3) * beat;
    ctx.save();
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * (0.40 - deep * 0.12),
                                       W / 2, H / 2, Math.max(W, H) * 0.68);
    g.addColorStop(0, 'rgba(200,0,16,0)');
    g.addColorStop(1, `rgba(200,0,16,${a.toFixed(3)})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  // 맞은 직후 가장자리가 붉어진다 — 화면 전체를 덮지 않아 전투가 가려지지 않는다
  if (R.hurtT > 0) {
    const a = Math.min(0.5, R.hurtT * 1.6);
    ctx.save();
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.32, W / 2, H / 2, Math.max(W, H) * 0.62);
    g.addColorStop(0, 'rgba(255,40,50,0)');
    g.addColorStop(1, `rgba(255,40,50,${a.toFixed(3)})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  ctx.textAlign = 'center';
  // 레퍼런스는 잡몹에 이름표를 안 단다 — 보스일 때만 크게 보여준다
  if (R.boss) {
    // 광폭화 중이면 배수를 같이 띄운다 — 얼마나 위험해졌는지가 숫자로 보여야 한다
    const en = enrage();
    const label = '👑 ' + lead.name + (en > 1 ? '  🔥×' + en.toFixed(1) : '');
    ctx.fillStyle = en > 1 ? '#ff7a5a' : FOE;
    ctx.font = '800 13px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif';
    ctx.strokeStyle = 'rgba(30,20,10,.7)'; ctx.lineWidth = 3;
    // 보스는 W*0.66 에 선다(위 drawn 참고). 이름표도 같은 x 여야 머리 위에 온다.
    ctx.strokeText(label, W * 0.66, feet - eH - 46);
    ctx.fillText(label, W * 0.66, feet - eH - 46);
  }


  // 스킬 섬광 — 전장을 한 번 밝힌다. 숫자만으로는 "터졌다" 가 안 읽힌다.
  // ── 스킬 연출 ── 6종이 전부 같은 보라 섬광이면 무엇이 터졌는지 안 읽힌다.
  // 모양·색은 balance.json 의 skills.fx 가 정한다(연출 전용, 피해와 무관).
  if (R.skillFxT > 0) {
    const def = (B.skills.fx || {})[R.skillFx] || ['#b59bff', 'flash'];
    const [col, kind] = def;
    const u = 1 - R.skillFxT / 0.35;             // 0 → 1
    const a = Math.min(0.42, R.skillFxT);
    const cy = H * GROUND * 0.92, cx = W * 0.66;
    ctx.save();
    ctx.globalAlpha = a;
    ctx.fillStyle = col; ctx.strokeStyle = col;
    if (kind === 'streak') {                      // 돌풍 — 가로로 긋는 선
      ctx.lineWidth = 3;
      for (let i = 0; i < 5; i++) {
        const yy = H * (0.28 + i * 0.1);
        const x0 = W * (u * 1.5 - 0.5 + i * 0.05);
        ctx.beginPath(); ctx.moveTo(x0 * W / W, yy); ctx.lineTo(x0 + W * 0.3, yy); ctx.stroke();
      }
    } else if (kind === 'ring') {                 // 비명 — 퍼지는 고리
      ctx.lineWidth = 4;
      for (let i = 0; i < 3; i++) {
        ctx.globalAlpha = a * (1 - i * 0.3);
        ctx.beginPath(); ctx.arc(cx, cy, W * (0.08 + u * 0.5) - i * 14, 0, 7); ctx.stroke();
      }
    } else if (kind === 'cone') {                 // 숨결 — 리드에서 뻗는 부채꼴
      ctx.beginPath();
      ctx.moveTo(W * 0.30, cy);
      ctx.lineTo(W * (0.30 + u * 0.75), cy - H * 0.16);
      ctx.lineTo(W * (0.30 + u * 0.75), cy + H * 0.10);
      ctx.closePath(); ctx.fill();
    } else if (kind === 'crack') {                // 지진 — 지면 균열
      ctx.lineWidth = 3;
      for (let i = 0; i < 4; i++) {
        const bx = W * (0.45 + i * 0.13);
        ctx.beginPath(); ctx.moveTo(bx, cy);
        ctx.lineTo(bx + (i % 2 ? 10 : -10), cy - H * 0.08 * u);
        ctx.lineTo(bx + (i % 2 ? -6 : 6), cy - H * 0.15 * u);
        ctx.stroke();
      }
    } else if (kind === 'grip') {                 // 포박 — 조여드는 테두리
      ctx.lineWidth = 10 * (1 - u * 0.6);
      const m = W * 0.06 * u;
      ctx.strokeRect(m, m, W - m * 2, H - m * 2);
    } else if (kind === 'splash') {               // 산성 — 번지는 얼룩
      for (let i = 0; i < 7; i++) {
        const an = i * 0.9 + u * 2;
        ctx.globalAlpha = a * (1 - u) * 1.4;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(an) * W * 0.18 * u, cy + Math.sin(an) * H * 0.10 * u, 10 + u * 16, 0, 7);
        ctx.fill();
      }
    } else {                                      // 폴백 — 예전 전체 섬광
      ctx.globalAlpha = Math.min(0.35, R.skillFxT);
      ctx.fillRect(0, 0, W, H);
    }
    ctx.restore();
  }

  // ── 피버 ── 화면 가장자리가 달아오르고 속도선이 진하게 흐른다. 리드 발밑에 불꽃 고리
  if (R.feverT > 0) {
    const a = Math.min(1, R.feverT * 2) * (0.75 + 0.25 * Math.sin(t * 12));
    ctx.save();
    const g = ctx.createRadialGradient(W / 2, H * 0.55, Math.min(W, H) * 0.25, W / 2, H * 0.55, Math.max(W, H) * 0.7);
    g.addColorStop(0, 'rgba(255,120,30,0)');
    g.addColorStop(1, `rgba(255,110,20,${(0.42 * a).toFixed(3)})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#ffcf6a'; ctx.lineWidth = 2.5; ctx.globalAlpha = 0.35 * a;
    for (let i = 0; i < 9; i++) {
      const yy = H * (0.08 + i * 0.105) + Math.sin(t * 7 + i) * 4, len = W * 0.14;
      const x0 = (t * 620 + i * 97) % (W + len) - len;
      ctx.beginPath(); ctx.moveTo(x0, yy); ctx.lineTo(x0 + len, yy); ctx.stroke();
    }
    ctx.globalAlpha = a;
    ctx.strokeStyle = '#ffb03a'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.ellipse(W * 0.30, feet, pH * (0.7 + 0.1 * Math.sin(t * 16)), pH * 0.22, 0, 0, 7); ctx.stroke();
    ctx.restore();
  }

  // ── 버프 가시화 ── 배속은 숫자로만 있어서 켜 둔 줄도 모른다. 가장자리에 속도선을 깐다.
  if ((S.spd || 1) > 1) {
    ctx.save();
    ctx.globalAlpha = 0.16 + 0.06 * Math.sin(t * 9);
    ctx.strokeStyle = '#ffd34d';
    ctx.lineWidth = 2;
    for (let i = 0; i < 6; i++) {
      const yy = H * (0.1 + i * 0.16) + Math.sin(t * 6 + i) * 4;
      const len = W * 0.09;
      const x0 = (t * 320 + i * 140) % (W + len) - len;
      ctx.beginPath(); ctx.moveTo(x0, yy); ctx.lineTo(x0 + len, yy); ctx.stroke();
    }
    ctx.restore();
  }

  // ── 데미지 숫자 · 금화 ──
  for (const f of R.fx) {
    if (f.delay > 0) continue;                  // 아직 뜰 차례가 아니다
    ctx.globalAlpha = Math.max(0, Math.min(1, f.life * 1.6));
    // 'foe' 는 **내가 받은** 피해다. 적 쪽에 띄우면 누가 맞았는지 거꾸로 읽힌다.
    const fx = f.type === 'foe'
      ? W * 0.30 + (f.jx || 0)
      : W * (0.62 + (f.x - 1) * 0.055) + (f.jx || 0);
    const fy = (f.type === 'foe' ? feet - pH * 1.15 : feet - eH * 1.05) + f.y;
    if (f.type === 'coin') {
      ctx.beginPath();
      ctx.arc(fx, fy, 5, 0, 7);
      ctx.fillStyle = '#ffd34d';
      ctx.fill();
      ctx.strokeStyle = '#b07d10';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      continue;
    }
    if (f.type === 'shard') {           // 명중 파편 — 리드 색으로 튄다
      const mon = B.roster.monsters.find(m => m.key === S.mon);
      ctx.fillStyle = mon?.bolt?.color || '#9ae6b4';
      ctx.fillRect(fx - 2, fy - 2, 4, 4);
      continue;
    }
    // 적에게 뜨는 공격 수치(평타·치명타·스킬)는 한 단계(2px)씩 줄였다 — 큰 단위(6.81az)가 여러 발
    // 겹치면 적 머리 위가 숫자로 덮였다. 크기 차이(평타 < 스킬 < 치명타)는 그대로 둔다.
    // 뜻밖의 보상 — 황금 병사 · 보스 상자 · 떨어진 젬. 평소 숫자보다 크고 오래 남는다(combat.fx 의 life)
    if (f.type === 'cut') { ctx.fillStyle = '#8ff0ff'; ctx.font = '900 20px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif'; }
    else if (f.type === 'block') { ctx.fillStyle = '#b8dcff'; ctx.font = '800 12px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif'; }
    else if (f.type === 'golden') { ctx.fillStyle = '#ffe24a'; ctx.font = '900 21px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif'; }
    else if (f.type === 'chest') { ctx.fillStyle = '#ffd34d'; ctx.font = '900 16px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif'; }
    else if (f.type === 'gem') { ctx.fillStyle = '#7fe3ff'; ctx.font = '900 16px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif'; }
    else if (f.type === 'foe') { ctx.fillStyle = '#ff6b6b'; ctx.font = '800 14px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif'; }
    else if (f.type === 'skill') { ctx.fillStyle = '#b59bff'; ctx.font = '800 18px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif'; }
    else if (f.type === 'crit') { ctx.fillStyle = '#ffe24a'; ctx.font = '800 20px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif'; }
    else if (f.type === 'gold') { ctx.fillStyle = '#ffd34d'; ctx.font = '800 15px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif'; }
    else { ctx.fillStyle = '#fff'; ctx.font = '800 14px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif'; }
    ctx.strokeStyle = 'rgba(30,20,10,.75)';
    ctx.lineWidth = 3;
    ctx.strokeText(f.text, fx, fy);
    ctx.fillText(f.text, fx, fy);
  }
  ctx.globalAlpha = 1;

  if (R.bannerT > 0 && R.bannerBig) {
    // 해금은 사건이다 — 띠를 깔고 크게. 조용히 지나가면 플레이어가 모르고 넘어간다.
    const a = Math.min(1, R.bannerT);
    const by = H * 0.30;
    ctx.globalAlpha = a * 0.88;
    ctx.fillStyle = '#1a1230';
    ctx.fillRect(0, by - 30, W, 60);
    ctx.fillStyle = '#d8b24a';
    ctx.fillRect(0, by - 31, W, 2);
    ctx.fillRect(0, by + 29, W, 2);
    ctx.globalAlpha = a;
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffd34d';
    ctx.font = '800 15px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif';
    ctx.fillText(tr('rd.newUnlock'), W * 0.5, by - 8);
    ctx.fillStyle = '#fff6c9';
    ctx.font = '800 13px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif';
    ctx.fillText(R.banner, W * 0.5, by + 14);
    ctx.globalAlpha = 1;
  } else if (R.bannerT > 0) {
    ctx.globalAlpha = Math.min(1, R.bannerT);
    ctx.fillStyle = '#fff6c9';
    ctx.font = '800 20px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif';
    ctx.strokeStyle = 'rgba(40,28,10,.8)';
    ctx.lineWidth = 4;
    ctx.strokeText(R.banner, W * 0.5, H * 0.18);
    ctx.fillText(R.banner, W * 0.5, H * 0.18);
    ctx.globalAlpha = 1;
  }

  // ── 보스 전용 체력바 ── 머리 위 작은 바로는 "보스" 가 안 읽힌다. 화면 위에 길게 깐다.
  if (R.boss) {
    const live = R.enemies.find(e => e.Lhp > L0);
    if (live) {
      const bw = W * 0.74, bx = (W - bw) / 2, by = H * 0.055;
      const fr = ratio(live.Lhp, live.Lmax);
      ctx.save();
      ctx.fillStyle = 'rgba(8,11,24,.72)';
      ctx.fillRect(bx - 3, by - 3, bw + 6, 14);
      ctx.fillStyle = '#2a1118';
      ctx.fillRect(bx, by, bw, 8);
      const hot = enrage() > 1;
      const g = ctx.createLinearGradient(bx, 0, bx + bw, 0);
      g.addColorStop(0, hot ? '#ff4a3a' : '#ff5a6e');
      g.addColorStop(1, hot ? '#ffb14a' : '#ff9a9a');
      ctx.fillStyle = g;
      ctx.fillRect(bx, by, bw * Math.max(0, Math.min(1, fr)), 8);
      // ── 관문: 남은 시간 ──
      // 관문은 스탯으로 못 버티고 **시간**에 죽는다. 그 시간이 안 보이면 왜 죽었는지
      // 알 수 없어 그냥 억울하다. 보스 체력바 바로 아래에 같이 깐다.
      const left = gateSecondsLeft();
      if (isFinite(left)) {
        const urgent = left < 10;
        ctx.font = '800 11px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = urgent ? '#ff6b6b' : '#ffd34d';
        const soft = gateSoft();
        ctx.fillText(tr('rd.gateTime', { s: Math.max(0, left).toFixed(0) })
          + (soft < 1 ? '  ' + tr('cb.weak', { p: Math.round((1 - soft) * 100) }) : ''), W / 2, by + 24);
      }
      ctx.restore();
    }
  }

  // ── 보스 등장 경고 ── 들어선 순간 1초. 가로 띠가 위아래로 열린다.
  if (R.bossIntroT > 0) {
    const u = 1 - R.bossIntroT / 1.0;                 // 0 → 1
    const open = Math.min(1, u * 3);                  // 빠르게 열리고
    const fade = R.bossIntroT < 0.3 ? R.bossIntroT / 0.3 : 1;   // 끝에서 사라진다
    const bh = H * 0.17 * open;
    ctx.save();
    ctx.globalAlpha = 0.82 * fade;
    ctx.fillStyle = 'rgba(14,4,8,.9)';
    ctx.fillRect(0, H * 0.42 - bh / 2, W, bh);
    ctx.strokeStyle = '#ff5a4a'; ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, H * 0.42 - bh / 2); ctx.lineTo(W, H * 0.42 - bh / 2);
    ctx.moveTo(0, H * 0.42 + bh / 2); ctx.lineTo(W, H * 0.42 + bh / 2);
    ctx.stroke();
    if (open > 0.6) {
      ctx.globalAlpha = fade;
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffd34d';
      ctx.font = '800 22px "Apple SD Gothic Neo","Hiragino Sans","Apple Color Emoji",system-ui,sans-serif';
      ctx.fillText(tr('rd.boss', { name: R.heroName }), W / 2, H * 0.42 + 8);
    }
    ctx.restore();
  }

  // ── 보스 처치 섬광 ──
  if (R.bossSlainT > 0) {
    ctx.save();
    ctx.globalAlpha = Math.min(0.75, R.bossSlainT * 1.5);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  ctx.restore();
}

export function preloadFor(stage) {
  preload('mon', S.mon, monTier(S.mon));
  preload('hero', heroAt(stage).key);
  // 적과 배경은 5스테이지마다 바뀐다. 다음 장면 것도 미리 받아둬야 교체되는 순간
  // 몇 프레임 동안 빈 칸/맨 캔버스가 비친다. 캐시에 넣기만 하면 예열된다.
  const next = stage + sceneEvery();
  // 한 웨이브에 지금까지 등장한 용사가 섞여 나오므로 풀 전체가 필요하다 (다음 구역 것까지).
  for (const h of heroPool(next)) preload('hero', h.key);
  // **층을 예열한다.** 예전엔 통짜(bgImage)를 예열했는데, 층이 생긴 뒤로는 그게
  // 지역당 ~320KB 를 더 받는 일이 됐다 — 받아 놓고 한 번도 안 그린다.
  bgLayers(zoneAt(stage).key);
  bgLayers(zoneAt(next).key);
}
