// 부팅 + 메인 루프.
// 언어팩이 가장 먼저 — balance.json 의 이름을 이 언어로 덮어쓰고(i18n.js) 고정 글자를 채운다
import { t, applyStatic } from './i18n.js';
import { B } from './balance.js';
import { S, load, loadNative, save, holdSaveTime } from './state.js';
import { enterStage, tick, setEventHandler, MODE, R, powerPulse } from './combat.js';
import { initRender, render, preloadFor, resize, bgAdvance } from './render.js';
import { initUI, refresh, toast } from './ui.js';
import { pendingOffline, claimOffline, fmtDuration } from './offline.js';
import { fmt } from './logmath.js';
import { autoBuyTick } from './stats.js';
import { initAds, playRewarded, isNative, adFailText } from './ads.js';
import { renderSkillBar, renderFever } from './ui-skills.js';
import { showTitle } from './ui-title.js';
import { startGuide } from './guide.js';
import * as sfx from './audio.js';
import { DEV } from './dev-flags.js';

load();
// 온라인(원격)·오프라인(번들) 출처가 세이브를 나눠 갖지 않게 기기 저장소 사본을 읽는다(state.js)
await loadNative();
applyStatic();

initAds().then(ok => console.log('[ads]', ok ? 'AdMob 초기화 완료' : (isNative() ? 'AdMob 실패 — 시뮬' : '웹 — 시뮬레이션')));

// 저장된 인벤토리에서 보유 효과를 다시 계산한다 (S.own 은 파생 캐시다)
const { recomputeGacha, ensureDaily: ensureFreePulls } = await import('./gacha.js');
const { ensureKeys } = await import('./dungeon.js');
const { ensureDaily } = await import('./daily.js');
const EV = await import('./events.js');
const { ensureLayer2 } = await import('./layer2.js');
recomputeGacha();
ensureFreePulls();
ensureKeys();
ensureDaily();
EV.ensureEvent();
EV.validate();          // 데이터가 젬 예산을 넘으면 콘솔 경고
ensureLayer2();

initRender(document.getElementById('game'));
initUI();
preloadFor(S.st);

// 전투는 **사건만 알린다.** 소리 연결은 여기서 한다 — combat.js 가 오디오를 직접 들면
// 전투 로직이 재생 실패에 얽힌다. 기존 동작(클리어 시 갱신·예열)은 그대로 둔다.
let lastHitSfx = 0;
setEventHandler(ev => {
  switch (ev.type) {
    case 'attack':    break;                    // 발사 자체는 조용하다 — 소리는 닿을 때 난다
    case 'impact':    sfx.attack(); break;      // 투사체가 맞은 순간
    // 물량전에선 병사 여럿이 잘게 때린다 — 매번 울리면 소리가 뭉개진다. 0.12초에 한 번만
    case 'playerHit': { const n = performance.now(); if (n - lastHitSfx > 120) { lastHitSfx = n; sfx.playerHit(); } break; }
    // 연쇄가 길수록 배경이 더 달린다 — 화면이 같이 앞으로 쏠려야 "몰아친다" 가 읽힌다
    case 'kill':      sfx.kill(); if (R.chain >= 3) bgAdvance(0.18 + Math.min(R.chain, 10) * 0.02); break;
    case 'wave':      bgAdvance(); break;        // 웨이브를 넘길 때 한 걸음 더
    // 뜻밖의 보상(황금 병사 · 은/금 상자 · 떨어진 젬) — 뽑기의 좋은 결과 소리를 빌린다. 귀로도 '오!' 가 와야 한다
    case 'powerUp':   sfx.upgrade(); break;     // 전투력이 한 계단 올랐다(combat.powerPulse)
    // ⑥⑦ 손맛 — 피버가 찼다 · 켰다 · 큰 공격을 끊었다 · 적이 힘을 모은다(보스는 경고음)
    case 'feverReady': sfx.gachaResult(0); break;
    case 'fever':     sfx.gachaResult(1); break;
    case 'cut':       sfx.upgrade(); sfx.kill(); break;
    case 'charge':    if (ev.boss) sfx.heartbeat(0.9); break;
    case 'lucky':     if (ev.what === 'gem') sfx.upgrade(); else sfx.gachaResult(1); break;
    // 클리어마다 다음 장면 자원을 예열한다 (적·배경이 5스테이지마다 바뀐다)
    case 'stageClear': refresh(); preloadFor(ev.stage + 1); bgAdvance(1.1); break;   // 스테이지는 더 길게
    case 'death':      refresh(); break;
    // 체력이 낮을수록 세게 — 위험이 소리로도 와야 한다
    case 'danger':     sfx.heartbeat(1 - ev.frac / 0.30); break;
  }
});

// 오프라인 보상 — **타이틀을 닫은 뒤** 띄운다. 먼저 띄우면 타이틀 뒤에 가려진다.
const off = pendingOffline();
if (off) holdSaveTime(S.t);          // 받을 때까지 저장 시각을 그대로 둔다(state.save)
function showOfflineReward() {
  if (!off) return;
  const box = document.getElementById('offline');
  document.getElementById('offTime').textContent = fmtDuration(off.seconds) +
    (off.seconds > off.capped ? ' ' + t('off.capped', { h: B.offline.capHours }) : '');
  document.getElementById('offGold').textContent = '+ ' + fmt(off.Lgold);
  // 2배(광고)는 오래 떠났다 온 사람에게만 — 잠깐 껐다 켤 때마다 작은 보상에 광고를 권하면 광고가 귀찮아진다
  const adOk = off.seconds >= (B.offline.adMinMinutes ?? 0) * 60;
  document.getElementById('offClaim2').style.display = adOk ? '' : 'none';
  // 버튼이 하나뿐이면 '그냥 받기' 의 '그냥' 이 어색하다
  const c1 = document.getElementById('offClaim');
  c1.textContent = adOk ? t('off.claim') : t('off.claimOnly');
  c1.dataset.i18n = adOk ? 'off.claim' : 'off.claimOnly';
  box.classList.add('on');
  document.getElementById('offClaim').onclick = () => {
    claimOffline(off, 1);
    holdSaveTime(0);
    save();
    box.classList.remove('on');
    refresh();
  };
  document.getElementById('offClaim2').onclick = async () => {
    if (!await playRewarded()) { toast(adFailText()); return; }
    claimOffline(off, 2);
    holdSaveTime(0);
    save();
    box.classList.remove('on');
    refresh();
    toast(t('off.doubled'));
  };
}

// 첫 화면 → (시작) → 오프라인 보상
// 첫 안내(guide.js)도 타이틀 뒤에 시작한다 — 새 세이브면 손잡고 안내, 아니면 메뉴 설명 카드만 켜진다
showTitle(() => { showOfflineReward(); startGuide(); }, () => sfx.init());   // 입력 핸들러 안에서 컨텍스트를 깨운다

enterStage(S.st, MODE.RUN);
refresh();

let last = performance.now();
let acc = 0;
function loop(now) {
  let dt = (now - last) / 1000;
  last = now;
  if (dt > 0.1) dt = 0.1;            // 탭 복귀 시 점프 방지
  // 배속은 **라이브 루프에만** 건다. 오프라인 보상은 실제 경과 시간으로 따로 계산하므로
  // 여기서 늘려도 그쪽은 영향받지 않는다(시뮬이 검증한 것도 전투 처리량뿐이다).
  let sdt = dt * (S.spd || 1) * DEV.speed;    // DEV.speed: 개발자 모드 배속(보통 1, 0 이면 멈춤)
  // ── 히트스톱 ── 큰 타격에 몇 프레임 멈춘다.
  // 멈춘 시간은 **버리지 않고 모아 둔다** — 그냥 건너뛰면 전투 처리량이 깎여
  // 시뮬과 어긋난다(치명타가 5.6초마다, 처치는 더 자주 온다).
  if (R.freeze > 0) {
    R.freeze -= dt;
    R.freezeBank += sdt;
    render(0);             // dt 0 — 화면이 그대로 멈춘다
    renderSkillBar();
    renderFever();
    requestAnimationFrame(loop);
    return;
  }
  if (R.freezeBank > 0) { sdt += R.freezeBank; R.freezeBank = 0; }   // 모아 둔 시간을 돌려준다
  // 개발자 모드로 크게 빨리 돌리면 한 프레임이 길어진다. tick 은 한 번에 공격 한 번이라
  // 그대로 넣으면 공격 횟수가 프레임 수에 묶인다 — 잘게 쪼개 돌린다. 평소(배속 ×1·×2)는 그대로.
  if (DEV.speed > 1 && sdt > 0.05) {
    const n = Math.min(80, Math.ceil(sdt / 0.05));
    for (let i = 0; i < n; i++) tick(sdt / n);
  } else tick(sdt);
  render(sdt);
  renderSkillBar();        // 쿨 채움은 매 프레임 — DOM 은 구성이 바뀔 때만 다시 만든다
  renderFever();
  acc += dt;
  if (acc > 0.25) {
    acc = 0;
    // 자동 강화 — 0.25초마다. 소리는 안 낸다(켜 두면 쉬지 않고 사서 끊임없이 울린다).
    if (S.autoBuy !== false && autoBuyTick(R.stage, R.boss) > 0) save();
    powerPulse(0.25);          // 세진 게 쌓이면 한 박자로 보여 준다 — 출처(자동 강화 · 뽑기 · 성장)는 묻지 않는다
    refresh();
  }
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

setInterval(() => save(), 5000);
addEventListener('visibilitychange', () => {
  if (document.hidden) { save(true); sfx.suspend(); }
  else sfx.resume();          // 밀린 소리는 suspend 에서 버렸으므로 몰아 울리지 않는다
});
addEventListener('pagehide', () => save(true));
// 패널을 열고 닫을 때 캔버스 크기가 바뀔 수 있다
new ResizeObserver(resize).observe(document.getElementById('game'));

// 디버그 훅 (브라우저 콘솔에서 상태 확인용)
window.MI = { S, R, B };
