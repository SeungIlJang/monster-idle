// 첫 안내 — ① 첫 1분 손잡고 안내(코치) ② 메뉴를 처음 열 때 설명 카드 + ❓ 로 다시 보기.
//
// 왜 넣었나(2026-12-11): 처음 켜면 누를 수 있는 것 19개가 설명 없이 한꺼번에 나오고, 자동 전투에
// 자동 강화까지 켜져 있어 손을 안 대도 1분에 5층이었다. "아무 설명 없이 진행된다 · 튜토리얼이 있었으면" 이
// 가장 많이 나온 의견이었다.
//
// 설계:
//  - **한꺼번에 설명하지 않는다.** 버튼 19개를 다 읽고 나서야 시작하는 게임은 아무도 안 읽는다.
//    코치는 "지금 누를 것 하나" 만 가리키고, 메뉴 설명은 그 메뉴를 처음 열었을 때 한 번 나온다.
//  - **막지 않는다.** 가리키는 동안에도 다른 곳을 누를 수 있다(다른 화면에 가면 숨었다가 돌아오면 다시 나온다).
//    읽기만 하는 말풍선(인사 · 장착 안내)만 확인을 눌러야 넘어간다. 언제든 '건너뛰기'.
//  - 강화를 직접 눌러 보게 하려고 **안내가 끝나기 전까지 자동 강화를 꺼 둔다.** 누르고 나면 켜 주고
//    그게 무엇인지 알려 준다 — 자동 강화가 처음부터 켜져 있으면 골드가 모이는 족족 사라져서
//    강화 버튼을 눌러도 아무 일도 없었다.
//  - 진행은 세이브(S.tut)에 둔다. 껐다 켜도 이어지고, 환생해도 다시 나오지 않는다.
//
// 이 모듈은 ui.js · ui-grow.js · ui-gacha.js 가 가져다 쓴다. 거꾸로는 가져오지 않는다(순환 import 방지) —
// 지금 열린 탭 같은 건 initGuide 로 받는다.
import { B, STAT_KEYS } from './balance.js';
import { S, save } from './state.js';
import { R } from './combat.js';
import { affordable } from './stats.js';
import { t } from './i18n.js';

const $ = id => document.getElementById(id);
const q = sel => document.querySelector(sel);
export const DONE = 99;

let ctx = { tab: () => 'battle', growTab: () => 'mine', setTab: () => {}, refresh: () => {} };
let started = false;       // 첫 화면(타이틀)을 닫은 뒤부터 보인다
let entered = 0;           // enter 를 돌린 걸음 — 새로고침 뒤 이어 할 때도 한 번 돈다
let lvBase = -1;           // 강화 걸음에 들어올 때의 스탯 레벨 합. 늘면 샀다는 뜻이다
let stepAt = 0;            // 이 걸음에 들어온 시각
let idleKick = false;      // 강화 걸음을 오래 내버려 둬서 자동 강화를 대신 켜 줬다
let drawn = '';            // 지금 그려진 말풍선 — 바뀔 때만 글자를 다시 쓴다

const lvSum = () => STAT_KEYS.reduce((a, k) => a + (S.lv[k] || 0), 0);
const feverReady = () => !!B.stage.fever && !(R.feverT > 0) && (R.feverG || 0) >= B.stage.fever.goal;
// 강화 걸음을 이만큼(초) 내버려 두면 자동 강화를 켜 준다 — 폰을 내려놓은 사람이 1층에서 굶지 않게
const IDLE_SEC = 45;

/**
 * 걸음. view() 가 지금 보여 줄 것을 낸다 — null 이면 숨는다(조건이 안 됐거나 다른 화면).
 *   { msg, ok }      읽기만 하는 말풍선(화면을 덮는다)
 *   { el, msg, ok }  el 을 가리키는 말풍선(덮지 않는다). ok 가 없으면 done() 이 참이 될 때 넘어간다
 */
const STEPS = [
  null,
  /* 1 인사 */ { view: () => ({ msg: t('tut.intro'), ok: true }) },
  /* 2 강화 */ {
    enter: () => { lvBase = lvSum(); idleKick = false; },
    done: () => lvSum() > lvBase,
    // 골드가 아직 모자라면 같은 자리를 가리킨 채 기다리라고 한다 — 아무것도 안 띄우면 안내가 끝난 줄 안다
    view: () => (ctx.tab() === 'battle' ? {
      el: q('#mainUpg .row[data-k="atk"]'),
      msg: affordable('atk') > 0 ? t('tut.upgrade', { stat: B.stats.atk.name }) : t('tut.upgradeWait', { stat: B.stats.atk.name }),
    } : null),
  },
  /* 3 자동 강화 */ {
    enter: () => { S.autoBuy = true; },
    view: () => (ctx.tab() === 'battle'
      ? { el: q('#mainUpg [data-auto]'), msg: idleKick ? t('tut.autoIdle') : t('tut.auto'), ok: true } : null),
  },
  /* 4 첫 뽑기 */ {
    done: () => !!S.tut.gift,
    view: () => (ctx.tab() === 'gacha' ? { el: $('gPF'), msg: t('tut.gachaPull') }
      : ctx.tab() === 'battle' ? { el: q('.nav[data-t="gacha"]'), msg: t('tut.gachaNav') } : null),
  },
  // 뽑기 화면에 있으면 방금 들어간 장착 칸을 가리킨다(덮어 버리면 무슨 얘긴지 안 보인다). 이미 나갔으면 말만 한다
  /* 5 장착 */ { view: () => (ctx.tab() === 'gacha' && $('gSlots') ? { el: $('gSlots'), msg: t('tut.gachaDone'), ok: true } : { msg: t('tut.gachaDone'), ok: true }) },
  /* 6 피버 */ {
    done: () => R.feverT > 0,
    view: () => (ctx.tab() === 'battle' && feverReady()
      ? { el: $('feverBtn'), msg: t('tut.fever', { s: B.stage.fever.sec, x: B.stage.fever.aspdMul }) } : null),
  },
  // 피버가 끝난 뒤에 나온다 — 방금 직접 켠 피버를 말풍선이 덮으면 안 된다
  /* 7 끝 */ { view: () => (ctx.tab() === 'battle' && !(R.feverT > 0) ? { el: $('stageBar'), msg: t('tut.end'), ok: true } : null) },
];

const active = () => started && S.tut.step >= 1 && S.tut.step < DONE;

function finish() {
  S.tut.step = DONE;
  S.autoBuy = true;          // 건너뛴 사람도 자동 강화는 켜진 채로 시작한다(시뮬이 가정하는 상태)
  save();
  draw();
  ctx.refresh();
}

function advance() {
  let n = S.tut.step + 1;
  if (n === 4 && S.tut.gift) n = 6;      // 첫 뽑기 선물을 이미 썼으면(다시 보기) 뽑기 걸음은 없다
  if (n === 6 && (S.tut.fv || !B.stage.fever)) n = 7;   // 피버를 스스로 눌러 본 사람에게 다시 시키지 않는다
  if (n >= STEPS.length) { finish(); return; }
  S.tut.step = n;
  save();
}

// ── 그리기 ───────────────────────────────────────────────────
function draw() {
  const c = $('coach');
  if (!c) return;
  const v = active() ? STEPS[S.tut.step].view() : null;
  // 가리킬 것이 있어야 하는데 화면에 없으면(아직 안 그려졌다 · 가려졌다) 숨는다
  const r = v && 'el' in v ? v.el?.getBoundingClientRect() : null;
  if (!v || ('el' in v && !(r && r.width > 0 && r.height > 0))) {
    c.classList.remove('on');
    drawn = '';
    return;
  }
  const wrap = $('wrap').getBoundingClientRect();
  const ring = $('coachRing'), bub = $('coachBub');
  if (r) {
    const pad = 4;
    ring.style.display = 'block';
    ring.style.left = (r.left - wrap.left - pad) + 'px';
    ring.style.top = (r.top - wrap.top - pad) + 'px';
    ring.style.width = (r.width + pad * 2) + 'px';
    ring.style.height = (r.height + pad * 2) + 'px';
    ring.style.borderRadius = getComputedStyle(v.el).borderRadius === '50%' ? '50%' : '14px';
    // 말풍선은 가리키는 것의 위·아래 중 넓은 쪽에 둔다
    const above = (r.top - wrap.top) > (wrap.bottom - r.bottom);
    bub.style.top = above ? '' : (r.bottom - wrap.top + 16) + 'px';
    bub.style.bottom = above ? (wrap.bottom - r.top + 16) + 'px' : '';
  } else {
    ring.style.display = 'none';
    bub.style.top = '30%';
    bub.style.bottom = '';
  }
  c.classList.toggle('msg', !r);
  const sig = S.tut.step + '|' + v.msg;
  if (sig !== drawn) {
    drawn = sig;
    $('coachTxt').innerHTML = v.msg;
    $('coachOk').style.display = v.ok ? '' : 'none';
    $('coachOk').textContent = S.tut.step === STEPS.length - 1 ? t('tut.start') : t('ui.ok');
    $('coachSkip').textContent = t('tut.skip');
    $('coachSkip').style.visibility = S.tut.step === STEPS.length - 1 ? 'hidden' : '';   // 마지막 걸음엔 건너뛸 게 없다
  }
  c.classList.add('on');
}

/** ui.refresh 가 0.25초마다 · 조작 직후에 부른다 */
export function guideTick() {
  if (!active()) return;
  if (R.feverT > 0 && !S.tut.fv) S.tut.fv = 1;
  for (let i = 0; i < STEPS.length; i++) {       // 조건이 이미 찬 걸음은 한 번에 넘긴다
    const step = S.tut.step, st = STEPS[step];
    if (!st) break;
    if (entered !== step) { entered = step; stepAt = performance.now(); st.enter?.(); }
    if (step === 2 && !idleKick && performance.now() - stepAt > IDLE_SEC * 1000) {
      idleKick = true;
      S.autoBuy = true;      // 다음 틱에 자동 강화가 사면 done 이 참이 돼 넘어간다
    }
    if (!st.done?.()) break;
    advance();
    if (S.tut.step >= DONE) return;
  }
  draw();
}

/** 타이틀을 닫은 뒤 부른다. 새 세이브면 안내를 시작하고, 하다 만 세이브면 이어 간다 */
export function startGuide() {
  started = true;
  if (S.tut.step === 0) { S.tut.step = 1; save(); }
  guideTick();
}

/** 설정의 '처음 안내 다시 보기' */
export function replayGuide() {
  S.tut.step = 1;
  S.tut.fv = 0;
  S.autoBuy = false;
  entered = 0;
  started = true;
  save();
  ctx.setTab('battle');
  guideTick();
}

// ── 메뉴 설명 카드 ───────────────────────────────────────────
// 문구는 전부 글자 그대로 t('…') 로 부른다 — 언어팩 검사기(tools/check-i18n.mjs)가 키를 코드에서 찾는다.
// 숫자는 balance.json 에서 읽어 넣는다. 밸런스를 바꾸면 설명도 같이 바뀐다.
// 이름(배너 · 던전 · 마스터리 노드)도 balance 에서 읽는다 — i18n 이 이미 이 언어로 덮어쓴 값이라 화면의 글자와 같다.
const M = B.layer2.mine, FV = B.stage.fever || { sec: 0, aspdMul: 1 };
const banner = k => B.gacha.banners.find(b => b.key === k) || { name: k, slotUnlock: [1] };
const dunName = k => B.dungeon.list.find(d => d.key === k)?.name || k;
const nodeName = k => B.layer2.mastery.nodes.find(n => n.key === k)?.name || k;
const CARDS = {
  battle: () => ({ ic: '⚔️', title: t('help.battle.t'), body: t('help.battle.b', { s: FV.sec, x: FV.aspdMul }), todo: t('help.battle.do') }),
  gacha: () => ({
    ic: '🎲', title: t('help.gacha.t'), todo: t('help.gacha.do'),
    body: t('help.gacha.b', {
      cost: B.gacha.costPerPull, free: B.gacha.freeAdPullsPerBanner, n: B.gacha.fuse.sameRarityToPromote,
      equip: banner('equip').name, skill: banner('skill').name, comp: banner('comp').name, compAt: banner('comp').slotUnlock[0],
    }),
  }),
  dun: () => ({
    ic: '🗝️', title: t('help.dun.t'), todo: t('help.dun.do'),
    body: t('help.dun.b', { keys: B.dungeon.keysPerDay, ads: B.dungeon.adRunsPerDay, gold: dunName('gold'), boss: dunName('boss'), raid: dunName('raid') }),
  }),
  daily: () => ({ ic: '📋', title: t('help.daily.t'), body: t('help.daily.b'), todo: t('help.daily.do') }),
  mine: () => ({ ic: '⛏️', title: t('help.mine.t'), body: t('help.mine.b', { min: M.pickMinutes, max: M.pickMax, bomb: M.bombPerDay }), todo: t('help.mine.do') }),
  mon: () => ({ ic: '🐾', title: t('help.mon.t'), body: t('help.mon.b', { m: B.layer2.collect.milestoneLevels.join('·'), p: B.layer2.collect.milestoneAtkPct }), todo: t('help.mon.do') }),
  mast: () => ({
    ic: '🌟', title: t('help.mast.t'), todo: t('help.mast.do'),
    body: t('help.mast.b', { atk: nodeName('atk'), hp: nodeName('hp'), gold: nodeName('gold'), gem: B.layer2.mastery.resetGems || 0 }),
  }),
  res: () => ({ ic: '🔬', title: t('help.res.t'), body: t('help.res.b', { per: B.layer2.research.atkPerLevel, n: B.layer2.research.rushPerDay }), todo: t('help.res.do') }),
  relic: () => ({ ic: '🏺', title: t('help.relic.t'), body: t('help.relic.b', { raid: dunName('raid') }), todo: t('help.relic.do', { raid: dunName('raid') }) }),
  pres: () => ({ ic: '♻️', title: t('help.pres.t'), body: t('help.pres.b', { st: B.prestige.unlockStage }), todo: t('help.pres.do') }),
};

/** 설명 카드를 띄운다. 본문은 '|' 로 나눈 줄이다 */
export function showHelp(key) {
  const def = CARDS[key];
  const ov = $('helpOv');
  if (!def || !ov) return;
  const c = def();
  $('helpT').textContent = `${c.ic} ${c.title}`;
  $('helpB').innerHTML = c.body.split('|').map(l => `<li>${l.trim()}</li>`).join('');
  $('helpDo').innerHTML = `<b>${t('help.todo')}</b> ${c.todo}`;
  $('helpFoot').textContent = t('help.again');
  $('helpOk').textContent = t('ui.ok');
  ov.classList.add('on');
}

/**
 * 메뉴를 열 때마다 부른다 — 처음 한 번만 카드를 띄운다.
 * 코치가 지금 이 화면에서 뭔가 가리키는 중이면 미룬다(본 것으로 치지 않으므로 다음에 열 때 나온다).
 */
export function visit(key) {
  if (!started || !CARDS[key] || S.tut.seen[key]) return;
  if (active() && STEPS[S.tut.step].view()) return;
  S.tut.seen[key] = 1;
  save();
  showHelp(key);
}

export function initGuide(c) {
  ctx = { ...ctx, ...c };
  // 강화를 직접 눌러 볼 때까지 자동 강화를 꺼 둔다. 타이틀 뒤에서도 전투는 돌고 있어서 부팅 때 바로 끈다
  if (S.tut.step < 3) S.autoBuy = false;
  const ok = $('coachOk'), skip = $('coachSkip');
  if (ok) ok.onclick = () => { advance(); guideTick(); draw(); };
  if (skip) skip.onclick = finish;
  const hOk = $('helpOk');
  if (hOk) hOk.onclick = () => $('helpOv').classList.remove('on');
  // ❓ — 패널 제목 옆 · 전투 화면 상태줄. 성장은 지금 열린 작은 탭의 설명을 띄운다
  for (const el of document.querySelectorAll('[data-help]')) {
    el.onclick = e => { e.stopPropagation(); showHelp(el.dataset.help === 'grow' ? ctx.growTab() : el.dataset.help); };
  }
}
