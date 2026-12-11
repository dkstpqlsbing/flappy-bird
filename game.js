// Flappy Bird — HTML/JS 버전 (유니티 프로젝트에서 옮김)
// 원본 구조: GameConfig / Tuning / PlayerMotor / WaveGenerator / SaveService / AudioService / World / GameUI / GameFlow
// 좌표: 월드 = H 단위(캐릭터 높이 16도트 = 1H), UI = 프레임 가운데 기준 도트(위쪽 +)
'use strict';

// ===================================================================== 설정값 (GameConfig)
const PPU = 16, REF_W = 480, REF_H = 270, PORT_W = 152;
const VIEW_W = REF_W / PPU, VIEW_H = REF_H / PPU;
const DT = 1 / 60, A_HOLD = 8;
const APEX_TH = 1.5, APEX_G = 0.35, APEX_MIN = 0.02, APEX_MAX = 0.08;
const PIPE_W = 1.5, MIN_PIPE = 1, GAP_SPREAD = 1.0, PERIOD_SPREAD = 0.3, PERIOD_STEP = 0.1;
const FIRST_WAVE_DELAY = 2, CHANCE_TOP = 0.3, CHANCE_BOTTOM = 0.3, SINGLE_OPEN_EXTRA = 2;
const GROUND_H = 2, FLOOR_Y = -VIEW_H / 2 + GROUND_H, PLAY_H = VIEW_H - GROUND_H;
const BIRD_X = -6, BIRD_HW = 0.375, BIRD_HH = 0.3125, START_Y = PLAY_H * 0.55;
const PORT_CAM_X = BIRD_X + 33 / PPU;
const VMY = 0.15, VMX = 0.1;
const LOADING_MIN = 2, PREPARED_WAVES = 6, RANK_SIZE = 10;
const SKY = '#70C5CE', BACKDROP = '#4FA4B0';

// ===================================================================== 수학 도우미 (Unity Mathf)
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const clamp01 = v => clamp(v, 0, 1);
const lerp = (a, b, t) => a + (b - a) * clamp01(t);
const repeat = (t, len) => t - Math.floor(t / len) * len;
// C#의 Math.Round/Mathf.RoundToInt 는 0.5에서 짝수로 반올림
function roundEven(v) {
  const f = Math.floor(v), d = v - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}
const approx = (a, b) => Math.abs(a - b) < 1e-5;

function makeRng(seed) {           // System.Random 대신 시드 고정 난수 (mulberry32)
  let s = seed >>> 0;
  const r = () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { nextDouble: r, next: (a, b) => a + Math.floor(r() * (b - a)) };
}

// ===================================================================== Tuning (설정에서 바꾸는 값)
const TUNING_DEFAULTS = {
  vJump: 8, vForward: 6.5, gRise: 30, gFall: 46, holdMax: 0.25,
  fallMax: 20, maxRise: 4, gap: 3.5, wavePeriod: 1.8, centerStep: 1.5,
};
const TUNING_PARAMS = [
  { label: '점프 힘',   key: 'vJump', min: 7,  step: 0.5, digits: 1 },
  { label: '상승 중력', key: 'gRise', min: 20, step: 2,   digits: 0 },
  { label: '하강 중력', key: 'gFall', min: 40, step: 3,   digits: 0 },
];
const PARAM_STEPS = 10;
const paramIndex = (p, t) => clamp(roundEven((t[p.key] - p.min) / p.step), 0, PARAM_STEPS);
const paramValue = (p, i) => Math.round((p.min + clamp(i, 0, PARAM_STEPS) * p.step) * 1e4) / 1e4;
const paramText = (p, t) => paramValue(p, paramIndex(p, t)).toFixed(p.digits);
const waveSpacing = t => t.vForward * (t.wavePeriod + PERIOD_SPREAD);

function sanitizeTuning(t) {
  const d = TUNING_DEFAULTS;
  const fix = (v, fb) => (typeof v === 'number' && isFinite(v)) ? v : fb;
  for (const p of TUNING_PARAMS) {
    const v = t[p.key];
    t[p.key] = (typeof v === 'number' && isFinite(v)) ? paramValue(p, roundEven((v - p.min) / p.step)) : paramValue(p, PARAM_STEPS / 2);
  }
  t.fallMax = clamp(fix(t.fallMax, d.fallMax), 8, 30);
  t.maxRise = clamp(fix(t.maxRise, d.maxRise), 2, 8);
  t.centerStep = clamp(fix(t.centerStep, d.centerStep), 0.25, 4);
  t.holdMax = d.holdMax; t.vForward = d.vForward; t.gap = d.gap; t.wavePeriod = d.wavePeriod;
  return t;
}
const tuningSame = (a, b) => Object.keys(TUNING_DEFAULTS).every(k => approx(a[k], b[k]));

// ===================================================================== PlayerMotor (가변 점프)
const motorStart = y => ({ y, vy: 0, jumpY: y, holdTime: 0, apexBudget: 0, assisting: false });

function motorStep(s, held, pressed, dt, t) {
  if (pressed) {
    s.jumpY = s.y; s.holdTime = 0; s.vy = t.vJump; s.assisting = true; s.apexBudget = -1;
  }
  if (s.assisting && !held) s.assisting = false;
  let a;
  if (s.assisting && s.vy > 0 && s.holdTime < t.holdMax) {
    a = A_HOLD;
    s.holdTime += dt;
    if (s.holdTime >= t.holdMax) s.assisting = false;
  } else {
    s.assisting = false;
    if (s.apexBudget < 0) s.apexBudget = lerp(APEX_MIN, APEX_MAX, s.holdTime / t.holdMax);
    let g = s.vy > 0 ? t.gRise : t.gFall;
    if (Math.abs(s.vy) < APEX_TH && s.apexBudget > 0) { g *= APEX_G; s.apexBudget -= dt; }
    a = -g;
  }
  s.vy += a * dt;
  if (s.vy < -t.fallMax) s.vy = -t.fallMax;
  s.y += s.vy * dt;
  if (s.y - s.jumpY > t.maxRise) {
    s.y = s.jumpY + t.maxRise;
    if (s.vy > 0) s.vy = 0;
    s.assisting = false;
  }
  const top = PLAY_H - BIRD_HH;
  if (s.y > top) { s.y = top; if (s.vy > 0) s.vy = 0; }
}

// ===================================================================== Wave + WaveGenerator (통과 경로 검증)
class Wave {
  constructor(id, tuning, x0) {
    this.id = id; this.tuning = tuning; this.x0 = x0;
    this.type = 'Both'; this.center = 0; this.gap = 0; this.gapExtra = 0; this.scored = false; this.solution = null;
  }
  get hasTop() { return this.type !== 'Bottom'; }
  get hasBottom() { return this.type !== 'Top'; }
  get Gap() { return this.gap + this.gapExtra; }
  get bottomLen() { return this.center - this.Gap / 2; }
  get topLen() { return PLAY_H - (this.center + this.Gap / 2); }
  xAt(t) { return this.x0 - this.tuning.vForward * t; }
  get passTime() { return (this.x0 + PIPE_W / 2 - (BIRD_X - BIRD_HW)) / this.tuning.vForward; }
  hits(y, t, mx = 0, my = 0) {
    const dx = Math.abs(this.xAt(t) - BIRD_X);
    if (dx >= PIPE_W / 2 + BIRD_HW + mx) return false;
    const hy = BIRD_HH + my;
    if (this.hasBottom && y - hy < this.bottomLen) return true;
    if (this.hasTop && y + hy > PLAY_H - this.topLen) return true;
    return false;
  }
}

const snapDot = v => roundEven(v * PPU) / PPU;

class WaveGenerator {
  constructor(seed, tuning) {
    this.seed = seed; this.tuning = tuning; this.rng = makeRng(seed);
    this.nextId = 0; this.prevCenter = START_Y;
    this.reachState = motorStart(START_Y); this.reachTime = 0;
    this.nextTime = FIRST_WAVE_DELAY;
    this.setSearch(false);
  }
  setSearch(fine) {
    const h = this.tuning.holdMax;
    this.seg = fine ? 0.125 : 0.25;
    this.holds = fine ? [-1, 0.02, 0.05, h * 0.48, h] : [-1, 0.02, h * 0.48, h];
  }
  centerMin(w) {
    return w.type === 'Bottom'
      ? Math.max(w.gap / 2 + MIN_PIPE, PLAY_H - SINGLE_OPEN_EXTRA - w.gap / 2)
      : w.gap / 2 + MIN_PIPE;
  }
  centerMax(w) {
    return w.type === 'Top'
      ? Math.min(PLAY_H - w.gap / 2 - MIN_PIPE, SINGLE_OPEN_EXTRA + w.gap / 2)
      : PLAY_H - w.gap / 2 - MIN_PIPE;
  }
  next() {
    const t = this.tuning, rng = this.rng;
    const w = new Wave(this.nextId++, t, BIRD_X + t.vForward * this.nextTime);
    const ps = roundEven(PERIOD_SPREAD / PERIOD_STEP);
    this.nextTime += t.wavePeriod + rng.next(-ps, ps + 1) * PERIOD_STEP;
    const r = rng.nextDouble();
    w.type = r < CHANCE_TOP ? 'Top' : r < CHANCE_TOP + CHANCE_BOTTOM ? 'Bottom' : 'Both';
    w.gap = t.gap + rng.next(0, roundEven(GAP_SPREAD / 0.25) + 1) * 0.25;

    for (let attempt = 0; attempt < 40; attempt++) {
      const c = this.prevCenter + (rng.nextDouble() * 2 - 1) * t.centerStep;
      w.center = snapDot(clamp(c, this.centerMin(w), this.centerMax(w)));
      if (this.tryAccept(w)) return w;
    }
    for (const o of [0, 0.5, -0.5, 1, -1, 1.5, -1.5]) {
      w.center = snapDot(clamp(this.prevCenter + o, this.centerMin(w), this.centerMax(w)));
      if (this.tryAccept(w)) return w;
    }
    for (const type of ['Both', 'Bottom', 'Top']) {
      for (let pass = 0; pass < 2; pass++) {
        w.type = type;
        this.setSearch(pass === 1);
        const limit = Math.max(t.centerStep, 0.5);
        for (let far = 0; far < 2; far++)
          for (w.gapExtra = 0; w.gapExtra <= 6; w.gapExtra += 0.5)
            for (let o = 0; o <= (far === 0 ? limit : PLAY_H); o += 0.5) {
              if (far === 1 && o <= limit) continue;
              for (const sign of (o === 0 ? [1] : [1, -1])) {
                const half = w.Gap / 2;
                w.center = snapDot(clamp(this.prevCenter + sign * o, half + MIN_PIPE, PLAY_H - half - MIN_PIPE));
                if (this.tryAccept(w)) { this.setSearch(false); return w; }
              }
            }
      }
    }
    this.setSearch(false);
    w.type = 'Both';
    console.warn(`[WaveGenerator] seed ${this.seed} wave ${w.id}: no validated path`);
    w.gapExtra = 0;
    w.center = snapDot(clamp(this.prevCenter, this.centerMin(w), this.centerMax(w)));
    this.prevCenter = w.center;
    return w;
  }
  tryAccept(w) {
    const path = [], out = {};
    if (!this.search(w, this.reachState, this.reachTime, path, 0, new Set(), out)) return false;
    w.solution = path;
    this.reachState = out.end;
    this.reachTime = w.passTime;
    this.prevCenter = w.center;
    return true;
  }
  search(w, s, t, path, depth, seen, out) {
    out.end = s;
    const pass = w.passTime;
    if (t >= pass) return true;
    const key = depth + ',' + roundEven(s.y * 8) + ',' + roundEven(s.vy * 2 + 512);
    if (seen.has(key)) return false;
    seen.add(key);
    const below = s.y < w.center, holds = this.holds;
    const steps = roundEven(this.seg / DT);
    for (let k = 0; k < holds.length; k++) {
      const hold = holds[below ? holds.length - 1 - k : k];
      const st = Object.assign({}, s);
      let tt = t, dead = false;
      for (let n = 0; n < steps && tt < pass; n++) {
        const pressed = hold > 0 && n === 0;
        const held = hold > 0 && n * DT < hold;
        motorStep(st, held, pressed, DT, this.tuning);
        tt += DT;
        if (st.y - BIRD_HH - VMY <= 0 || w.hits(st.y, tt, VMX, VMY)) { dead = true; break; }
      }
      if (dead) continue;
      if (hold > 0) path.push([t, hold]);
      if (this.search(w, st, tt, path, depth + 1, seen, out)) return true;
      if (hold > 0) path.pop();
    }
    return false;
  }
}

// ===================================================================== SaveService (localStorage)
const SAVE_KEY = 'flappybird-save', SCHEMA = 5;

function newSave() {
  return { schemaVersion: SCHEMA, playCount: 0, lastScore: 0, bestScore: 0, lastCompletedRunId: '',
           bgmVolume: 0.8, sfxVolume: 0.8, screenMode: 0, tuning: Object.assign({}, TUNING_DEFAULTS), ranking: [] };
}

function sanitizeSave(d) {
  d.playCount = Math.max(0, d.playCount | 0);
  d.lastScore = Math.max(0, d.lastScore | 0);
  d.bestScore = Math.max(0, d.bestScore | 0);
  d.bgmVolume = Math.round(clamp01(+d.bgmVolume || 0) * 10) / 10;
  d.sfxVolume = Math.round(clamp01(+d.sfxVolume || 0) * 10) / 10;
  if (typeof d.lastCompletedRunId !== 'string') d.lastCompletedRunId = '';
  if (!(d.screenMode >= 0 && d.screenMode <= 3)) d.screenMode = 0;
  d.tuning = sanitizeTuning(Object.assign({}, TUNING_DEFAULTS, d.tuning || {}));
  if (!Array.isArray(d.ranking)) d.ranking = [];
  d.ranking = d.ranking.filter(r => r && r.score >= 0).sort((a, b) => b.score - a.score).slice(0, RANK_SIZE);
  d.schemaVersion = SCHEMA;
  return d;
}

class SaveService {
  constructor() {
    this.pending = false;
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      this.data = raw ? sanitizeSave(Object.assign(newSave(), JSON.parse(raw))) : newSave();
    } catch (e) {
      console.error('[SaveService] 저장 데이터 손상, 기본값 사용', e);
      this.data = newSave();
    }
  }
  save() {
    try {
      sanitizeSave(this.data);
      localStorage.setItem(SAVE_KEY, JSON.stringify(this.data));
      this.pending = false;
      return true;
    } catch (e) {
      this.pending = true;
      return false;
    }
  }
  beginRun() { this.data.playCount++; this.save(); }
  addRanking(score, runId) {
    const r = this.data.ranking;
    if (score <= 0) return 0;
    let i = 0;
    while (i < r.length && r[i].score >= score) i++;
    if (i >= RANK_SIZE) return 0;
    const n = new Date(), p = v => String(v).padStart(2, '0');
    r.splice(i, 0, { score, runId, date: `${n.getFullYear()}.${p(n.getMonth() + 1)}.${p(n.getDate())}` });
    if (r.length > RANK_SIZE) r.pop();
    return i + 1;
  }
  completeRun(runId, score) {
    const d = this.data;
    if (d.lastCompletedRunId === runId) return { record: false, rank: 0 };
    const record = score > d.bestScore;
    d.lastScore = score;
    d.bestScore = Math.max(d.bestScore, score);
    d.lastCompletedRunId = runId;
    const rank = this.addRanking(score, runId);
    this.save();
    return { record, rank };
  }
}

// ===================================================================== AudioService (8비트 합성음)
const RATE = 22050;
const square = (f, t, duty) => repeat(f * t, 1) < duty ? 1 : -1;
const env = (t, d, attack) => clamp01(t / attack) * clamp01(1 - t / d);
const note = s => 440 * Math.pow(2, s / 12);
const triP = ph => 4 * Math.abs(ph - 0.5) - 1;
const H = -100, R = 99;

const LOBBY_LEAD = [
  7, H, 10, 15, R, 10, 7, H,     12, H, 15, 19, R, 15, 12, H,
  8, H, 12, 15, R, 12, 8, 12,    10, H, 14, 17, R, 14, 10, H,
  19, H, 17, 15, 17, H, 15, 10,  12, H, 10, 12, 15, H, 12, H,
  8, 10, 12, 15, 17, H, 15, 12,  14, H, 10, H, 14, 17, 15, R];
const LOBBY_BASS = [
  -21, -9, -14, -9, -21, -9, -14, -9,       -24, -12, -17, -12, -24, -12, -17, -12,
  -28, -16, -21, -16, -28, -16, -21, -16,   -26, -14, -19, -14, -26, -14, -19, -14,
  -21, -9, -14, -9, -21, -9, -14, -9,       -24, -12, -17, -12, -24, -12, -17, -12,
  -28, -16, -21, -16, -28, -16, -21, -16,   -26, -14, -19, -14, -26, -14, -19, -14];
const GAME_LEAD = [
  15, H, 10, 15, R, 15, 17, 19,   17, H, 14, 10, R, 14, 17, 22,
  19, H, 15, 12, R, 15, 19, 22,   20, H, 19, 17, 15, H, 12, H,
  15, 15, 19, 15, 22, H, 19, 15,  14, 17, 22, H, 17, H, 14, 10,
  12, 15, 19, H, 24, H, 22, 19,   20, H, 19, H, 17, H, 14, R];
const GAME_BASS = [
  -21, -9, -21, -9, -21, -9, -21, -9,       -26, -14, -26, -14, -26, -14, -26, -14,
  -24, -12, -24, -12, -24, -12, -24, -12,   -28, -16, -28, -16, -28, -16, -28, -16,
  -21, -9, -21, -9, -21, -9, -21, -9,       -26, -14, -26, -14, -26, -14, -26, -14,
  -24, -12, -24, -12, -24, -12, -24, -12,   -28, -16, -28, -16, -26, -14, -26, -14];

function synth(duration, f) {
  const n = Math.ceil(duration * RATE), data = new Float32Array(n);
  for (let i = 0; i < n; i++) data[i] = clamp(f(i / RATE, duration), -1, 1) * 0.7;
  return data;
}

function song(bpm, lead, bass, drums, duty, drumLevel) {
  const eighth = 60 / bpm / 2, steps = lead.length;
  const n = Math.ceil(steps * eighth * RATE), data = new Float32Array(n);
  const rng = makeRng(3);
  const resolve = seq => { let last = R; return seq.map(v => last = v === H ? last : v); };
  const starts = seq => { let s = 0; return seq.map((v, i) => s = v === H ? s : i * eighth); };
  const nextIsNew = (seq, s) => s + 1 >= seq.length || seq[s + 1] !== H;
  const leadStart = starts(lead), bassStart = starts(bass), leadNote = resolve(lead), bassNote = resolve(bass);
  let lp = 0;
  const lpK = 1 - Math.exp(-2 * Math.PI * 1400 / RATE);
  let leadPh = 0, bassPh = 0, kickPh = 0, lastStep = -1;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const s = Math.min(Math.floor(t / eighth), steps - 1);
    const st = t - s * eighth;
    let v = 0;
    if (s !== lastStep) { lastStep = s; kickPh = 0; }
    let x = 0;
    if (leadNote[s] !== R) {
      const nt = t - leadStart[s];
      leadPh = (leadPh + note(leadNote[s] - 12) / RATE) % 1;
      let e = clamp01(nt / 0.012) * lerp(1, 0.3, clamp01(nt / 0.5));
      if (nextIsNew(lead, s) && st > eighth * 0.8) e *= clamp01((eighth - st) / (eighth * 0.2));
      x = (triP(leadPh) * 0.75 + (leadPh < duty ? 1 : -1) * 0.25) * e;
    }
    lp += lpK * (x - lp);
    v += lp * 0.22;
    if (bassNote[s] !== R) {
      const nt = t - bassStart[s];
      bassPh = (bassPh + note(bassNote[s]) / RATE) % 1;
      let e = clamp01(nt / 0.005);
      if (nextIsNew(bass, s) && st > eighth * 0.85) e *= clamp01((eighth - st) / (eighth * 0.15));
      v += triP(bassPh) * 0.32 * e;
    }
    const dc = drums[s % drums.length];
    if (dc === 'k') {
      kickPh = (kickPh + lerp(150, 45, clamp01(st / 0.08)) / RATE) % 1;
      v += triP(kickPh) * clamp01(1 - st / 0.12) * 0.5 * drumLevel;
    } else if (dc === 's') v += (rng.nextDouble() * 2 - 1) * clamp01(1 - st / 0.06) * 0.15 * drumLevel;
    else if (dc === 'h') v += (rng.nextDouble() * 2 - 1) * clamp01(1 - st / 0.015) * 0.03 * drumLevel;
    data[i] = clamp(v, -1, 1) * 0.8;
  }
  return data;
}

class AudioService {
  constructor(bgmVol, sfxVol) {
    const noise = makeRng(7);
    const nz = () => noise.nextDouble() * 2 - 1;
    this.raw = {
      jump: synth(0.12, (t, d) => square(lerp(380, 900, t / d), t, 0.5) * env(t, d, 0.004)),
      score: synth(0.25, (t, d) => square(t < 0.07 ? 988 : 1319, t, 0.5) * env(t, d, 0.004)),
      click: synth(0.05, (t, d) => square(660, t, 0.5) * env(t, d, 0.003)),
      hit: synth(0.35, (t, d) => nz() * clamp01(1 - t / 0.12) * 0.9 + square(lerp(220, 70, t / d), t, 0.5) * env(t, d, 0.005) * 0.6),
      fall: synth(0.6, (t, d) => square(lerp(900, 180, t / d), t, 0.25) * env(t, d, 0.01) * 0.5),
      launch: synth(0.3, (t, d) => nz() * env(t, d, 0.05) * 0.35 + square(lerp(300, 1200, t / d), t, 0.5) * env(t, d, 0.004) * 0.5),
      record: synth(0.9, (t, d) => {
        const notes = [3, 7, 10, 15];
        const k = Math.min(Math.floor(t / 0.09), notes.length - 1);
        const nt = t - k * 0.09, nd = k < notes.length - 1 ? 0.09 : d - (notes.length - 1) * 0.09;
        return (square(note(notes[k]), t, 0.25) * 0.7 + square(note(notes[k] - 12), t, 0.5) * 0.3) * env(nt, nd, 0.004);
      }),
      Lobby: song(116, LOBBY_LEAD, LOBBY_BASS, 'k.h.k.s.', 0.5, 0.45),
      Game: song(160, GAME_LEAD, GAME_BASS, 'khskkhsh', 0.5, 0.7),
    };
    this.ac = null; this.buf = {};
    this.current = 'None'; this.src = null; this.offset = 0; this.startedAt = 0; this.paused = false;
    this.bgmVol = bgmVol; this.sfxVol = sfxVol;
  }
  // 브라우저는 사용자가 한 번 누른 뒤에야 소리를 낼 수 있다
  unlock() {
    if (!this.ac) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ac = new AC();
      for (const k in this.raw) {
        const b = this.ac.createBuffer(1, this.raw[k].length, RATE);
        b.getChannelData(0).set(this.raw[k]);
        this.buf[k] = b;
      }
      this.bgmGain = this.ac.createGain(); this.bgmGain.connect(this.ac.destination);
      this.sfxGain = this.ac.createGain(); this.sfxGain.connect(this.ac.destination);
      this.setBgm(this.bgmVol); this.setSfx(this.sfxVol);
    }
    if (this.ac.state === 'suspended') this.ac.resume();
    if (this.current !== 'None' && !this.src && !this.paused) this.startBgm();
  }
  setBgm(v) { this.bgmVol = v; if (this.bgmGain) this.bgmGain.gain.value = clamp01(v) * 0.5; }
  setSfx(v) { this.sfxVol = v; if (this.sfxGain) this.sfxGain.gain.value = clamp01(v); }
  startBgm() {
    if (!this.ac || this.current === 'None') return;
    const s = this.ac.createBufferSource();
    s.buffer = this.buf[this.current]; s.loop = true;
    s.connect(this.bgmGain);
    s.start(0, this.offset % s.buffer.duration);
    this.startedAt = this.ac.currentTime - this.offset;
    this.src = s;
  }
  stopBgm() { if (this.src) { try { this.src.stop(); } catch (e) {} this.src.disconnect(); this.src = null; } }
  play(track) {
    if (track === this.current) return;
    this.current = track;
    this.stopBgm();
    this.offset = 0; this.paused = false;
    this.startBgm();
  }
  pause(p) {
    if (p === this.paused) return;
    this.paused = p;
    if (p) {
      if (this.src) this.offset = (this.ac.currentTime - this.startedAt) % this.src.buffer.duration;
      this.stopBgm();
    } else this.startBgm();
  }
  shot(name, vol = 1) {
    if (!this.ac) return;
    const s = this.ac.createBufferSource();
    s.buffer = this.buf[name];
    if (vol === 1) s.connect(this.sfxGain);
    else { const g = this.ac.createGain(); g.gain.value = vol; s.connect(g); g.connect(this.sfxGain); }
    s.start();
  }
  jump() { this.shot('jump'); }
  score() { this.shot('score'); }
  hit() { this.shot('hit'); this.shot('fall', 0.8); }
  click() { this.shot('click'); }
  record() { this.shot('record'); }
  launch() { this.shot('launch'); }
}

// ===================================================================== 그림 불러오기
const ART = ['background', 'bird_0', 'bird_1', 'bird_2', 'bird_dead', 'cloud', 'ground', 'nest', 'tree', 'pipe_body', 'pipe_cap',
  'title_logo', 'icon_medal_bronze', 'icon_medal_gold', 'icon_medal_silver', 'icon_pause', 'icon_settings', 'icon_trophy',
  'ui_button', 'ui_button_pressed', 'ui_knob', 'ui_panel', 'ui_slider_bg', 'ui_slider_fill',
  'digits_0', 'digits_1', 'digits_2', 'digits_3', 'digits_4', 'digits_5', 'digits_6', 'digits_7', 'digits_8', 'digits_9',
  'glyphs_light', 'glyphs_dark', 'glyphs_button', 'glyphs_white'];
// 9분할 테두리 (왼쪽, 아래, 오른쪽, 위)
const BORDERS = { ui_button: [8, 8, 8, 8], ui_button_pressed: [8, 8, 8, 8], ui_panel: [16, 16, 16, 16], ui_slider_bg: [4, 0, 4, 0], ui_slider_fill: [4, 0, 4, 0] };
const IMG = {};
const F = {};
const CELL = 14, SPACE_ADV = 4;

function loadImage(name) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('그림 없음: ' + name));
    im.src = 'art/' + name + '.png';
  });
}

function flipV(im) {
  const c = document.createElement('canvas');
  c.width = im.width; c.height = im.height;
  const x = c.getContext('2d');
  x.translate(0, im.height); x.scale(1, -1); x.drawImage(im, 0, 0);
  return c;
}

async function loadAssets() {
  await Promise.all(ART.map(async n => { IMG[n] = await loadImage(n); }));
  IMG.pipe_body_flip = flipV(IMG.pipe_body);
  IMG.pipe_cap_flip = flipV(IMG.pipe_cap);
  for (const [key, name] of [['light', 'glyphs_light'], ['dark', 'glyphs_dark'], ['button', 'glyphs_button'], ['white', 'glyphs_white']]) {
    // art/glyphs.js 가 있으면 그걸 쓴다 (파일을 더블클릭해서 열면 fetch가 막히므로)
    const txt = window.GLYPHS && window.GLYPHS[name] ? window.GLYPHS[name] : await (await fetch('art/' + name + '.txt')).text();
    const map = new Map();
    let i = 0;
    for (const line of txt.split('\n')) {
      const p = line.replace(/\r$/, '').split('\t');
      if (p.length < 3 || p[0].length === 0) continue;
      map.set(p[0][0], { index: i++, xoff: parseInt(p[1], 10), adv: parseInt(p[2], 10) });
    }
    F[key] = { img: IMG[name], map, gap: name.includes('light') ? 1 : -1 };
  }
}

function measure(font, s) {
  let w = 0, any = false;
  for (const c of s) {
    if (c === ' ') { w += SPACE_ADV; continue; }
    const g = font.map.get(c);
    if (!g) continue;
    w += g.adv + font.gap; any = true;
  }
  return any ? w - font.gap : w;
}

// ===================================================================== 화면 (도트 캔버스)
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
let CW = REF_W, CH = REF_H;   // 캔버스 크기(도트)
let FW = REF_W;               // 게임 프레임 폭(도트): 가로 480, 세로·분할 152
let OX = 0, OY = 0;           // 캔버스 안 프레임 왼쪽 위
let SCALE = 1;

function resize() {
  const dpr = window.devicePixelRatio || 1;
  const devW = Math.round(innerWidth * dpr), devH = Math.round(innerHeight * dpr);
  // Pixel Perfect Camera: 도트 1개 = 정수 배율 화면 픽셀 (창이 프레임보다 작으면 비율로 축소)
  const fit = Math.min(devW / FW, devH / REF_H);
  SCALE = fit >= 1 ? Math.floor(fit) : fit;
  CW = Math.ceil(devW / SCALE); CH = Math.ceil(devH / SCALE);
  if (canvas.width !== CW || canvas.height !== CH) { canvas.width = CW; canvas.height = CH; }
  canvas.style.width = (CW * SCALE / dpr) + 'px';
  canvas.style.height = (CH * SCALE / dpr) + 'px';
  OX = Math.floor((CW - FW) / 2); OY = Math.floor((CH - REF_H) / 2);
  ctx.imageSmoothingEnabled = false;
}

// UI 좌표(프레임 가운데 기준, 위가 +) → 캔버스 좌표
const ux = x => OX + FW / 2 + x;
const uy = y => OY + REF_H / 2 - y;

function drawSliced(im, border, l, t, w, h) {
  if (!border) { ctx.drawImage(im, l, t, w, h); return; }
  let [bl, bb, br, bt] = border;
  const sw = im.width, sh = im.height;
  // 칸이 테두리보다 작으면 테두리를 줄인다
  if (bl + br > w) { const k = w / (bl + br); bl = Math.floor(bl * k); br = w - bl; }
  if (bb + bt > h) { const k = h / (bb + bt); bb = Math.floor(bb * k); bt = h - bb; }
  const sx = [0, border[0], sw - border[2], sw], sy = [0, border[3], sh - border[1], sh];
  const dx = [l, l + bl, l + w - br, l + w], dy = [t, t + bt, t + h - bb, t + h];
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      const sW = sx[i + 1] - sx[i], sH = sy[j + 1] - sy[j], dW = dx[i + 1] - dx[i], dH = dy[j + 1] - dy[j];
      if (sW > 0 && sH > 0 && dW > 0 && dH > 0) ctx.drawImage(im, sx[i], sy[j], sW, sH, dx[i], dy[j], dW, dH);
    }
}

function drawText(font, text, xMin, w, cy, alignX) {
  if (!text) return;
  let x = Math.floor(xMin + (w - measure(font, text)) * alignX);
  const bottom = Math.floor(cy - CELL / 2);
  const top = uy(bottom + CELL);
  for (const ch of text) {
    if (ch === ' ') { x += SPACE_ADV; continue; }
    const g = font.map.get(ch);
    if (!g) { console.warn('글리프 없음', ch); continue; }
    ctx.drawImage(font.img, g.index * CELL, 0, CELL, CELL, ux(x - g.xoff), top, CELL, CELL);
    x += g.adv + font.gap;
  }
}

const numWidth = v => String(v).length * 11 + 1;

// ===================================================================== UI 트리 (uGUI 대신)
function node(parent, props) {
  const n = Object.assign({ type: 'rect', x: 0, y: 0, w: 0, h: 0, px: 0.5, py: 0.5, visible: true, children: [] }, props);
  if (parent) parent.children.push(n);
  return n;
}
const show = (n, on) => { if (n) n.visible = on; };

function drawNode(n, ax, ay) {
  if (!n.visible) return;
  const cx = ax + n.x, cy = ay + n.y;
  const l = cx - n.w * n.px, b = cy - n.h * n.py;
  n._l = l; n._b = b; n._cx = cx; n._cy = cy;
  const L = Math.round(ux(l)), T = Math.round(uy(b + n.h));
  switch (n.type) {
    case 'image': {
      const sprite = n.button && (n.selected || (n.pressing && n.hover && n.interactable)) ? 'ui_button_pressed' : n.sprite;
      drawSliced(IMG[sprite], n.sliced ? BORDERS[sprite] : null, L, T, Math.round(n.w), Math.round(n.h));
      break;
    }
    case 'solid':
      ctx.fillStyle = n.color; ctx.fillRect(L, T, Math.round(n.w), Math.round(n.h));
      break;
    case 'text':
      drawText(n.font, n.text, l, n.w, cy, n.alignX);
      break;
    case 'number': {
      if (n.value == null) break;
      const s = String(n.value);
      const x = Math.floor(l + (n.w - numWidth(n.value)) * n.alignX);
      for (let i = 0; i < s.length; i++) ctx.drawImage(IMG['digits_' + s[i]], ux(x + i * 11), Math.round(uy(cy + 9)));
      break;
    }
  }
  for (const c of n.children) drawNode(c, cx, cy);
}

const inside = (n, p) => p.x >= n._l && p.x < n._l + n.w && p.y >= n._b && p.y < n._b + n.h;

// 맨 위(나중에 그린 것)부터 눌린 대상 찾기
function hitTest(n, p) {
  if (!n.visible || n._l === undefined) return null;
  for (let i = n.children.length - 1; i >= 0; i--) {
    const h = hitTest(n.children[i], p);
    if (h) return h;
  }
  if ((n.button || n.slider || n.blocker) && inside(n, p)) return n;
  return null;
}

const UI = {
  rect: (p, x, y, w, h) => node(p, { x, y, w, h }),
  image: (p, sprite, x, y, w, h, sliced = false) => node(p, { type: 'image', sprite, x, y, w, h, sliced }),
  panel: (p, x, y, w, h) => UI.image(p, 'ui_panel', x, y, w, h, true),
  blocker: p => node(p, { w: 4000, h: 4000, blocker: true }),
  solid: (p, color, x, y, w, h) => node(p, { type: 'solid', color, x, y, w, h }),
  text: (p, text, x, y, w = 240, dark = false, alignX = 0.5) =>
    node(p, { type: 'text', text, x, y, w, h: CELL, font: dark ? F.dark : F.light, alignX }),
  number: (p, x, y, w = 96, alignX = 0.5) => node(p, { type: 'number', value: null, x, y, w, h: 18, alignX }),
  button(p, label, x, y, w, h, onClick) {
    const b = UI.image(p, 'ui_button', x, y, w, h, true);
    Object.assign(b, { button: true, interactable: true, onClick });
    UI.text(b, label, 0, -1, w).font = F.button;
    return b;
  },
  iconButton(p, icon, x, y, onClick) {
    const b = UI.button(p, '', x, y, 24, 24, onClick);
    const im = IMG[icon], w = im.width, h = im.height;
    UI.image(b, icon, (w % 2) * 0.5, -1 + (h % 2) * 0.5, w, h);
    return b;
  },
  slider(p, x, y, onChange) {
    const W = 122;
    const r = node(p, { x, y, w: W, h: 16, slider: true, index: 0, onChange });
    UI.image(r, 'ui_slider_bg', 0, 0, W, 8, true);
    r.fill = UI.image(r, 'ui_slider_fill', -W / 2, 0, 8, 8, true);
    r.fill.px = 0;
    r.knob = UI.image(r, 'ui_knob', 0, 0, 12, 12);
    sliderSet(r, 0);
    return r;
  },
};

function sliderSet(r, i) {
  r.index = clamp(i, 0, 10);
  const cx = -61 + 6 + r.index * 11;
  r.knob.x = cx;
  r.fill.w = Math.max(8, cx + 61);
}

// ===================================================================== 입력 (InputAdapter)
const input = {
  held: false, pendingPress: false, mouseInside: false,
  spaceDown: false, spacePressedFrame: false, escPressedFrame: false,
  pointerDown: false, pointerPressedFrame: null,
  gameRect: null, blocked: null,
  poll() {
    let pressed = this.spacePressedFrame;
    const p = this.pointerPressedFrame;
    if (p && this.counts(p)) { this.mouseInside = true; pressed = true; }
    if (!this.pointerDown) this.mouseInside = false;
    const held = this.spaceDown || this.mouseInside;
    if (pressed && !this.held) this.pendingPress = true;
    this.held = held;
  },
  counts(p) {
    const r = this.gameRect;
    return (!r || (p.x >= r.l && p.x < r.l + r.w && p.y >= r.b && p.y < r.b + r.h)) && !(this.blocked && this.blocked(p));
  },
  consumePress() { const p = this.pendingPress; this.pendingPress = false; return p; },
  clear() { this.pendingPress = false; },
  endFrame() { this.spacePressedFrame = false; this.escPressedFrame = false; this.pointerPressedFrame = null; },
};

// ===================================================================== World (배경·기둥·새)
class World {
  constructor() {
    this.clouds = [6.5, 4.75, 7.25, 5.5].map((y, i) => ({ x: -VIEW_W / 2 + i * 8.5, y }));
    this.groundX = -VIEW_W / 2 - 2;
    this.backX = -VIEW_W / 2 - 8;
    this.birdY = START_Y; this.birdSprite = 'bird_0'; this.flapTime = 0;
    this.nestVisible = false; this.nestX = BIRD_X;
    this.waves = []; this.t = 0;
  }
  setNest(offset, visible) { this.nestVisible = visible; this.nestX = BIRD_X - offset; }
  setScroll(scroll) {
    const left = -VIEW_W / 2;
    this.groundX = left - 2 - repeat(scroll, 2);
    this.backX = left - 8 - repeat(scroll * 0.25, 8);
    const span = VIEW_W + 4;
    this.clouds.forEach((c, i) => { c.x = repeat(i * 8.5 - scroll * 0.1, span) + left - 2; });
  }
  setBird(y, alive, dt, flapSpeed = 10) {
    const frames = ['bird_0', 'bird_1', 'bird_2', 'bird_1'];
    if (alive && flapSpeed <= 0) this.birdSprite = 'bird_1';
    else if (alive) { this.flapTime += dt * flapSpeed; this.birdSprite = frames[Math.floor(this.flapTime) % 4]; }
    else this.birdSprite = 'bird_dead';
    this.birdY = y;
  }
  clearPipes() { this.waves = []; }
  syncPipes(waves, t) { this.waves = waves; this.t = t; }

  draw(camX, camY) {
    const sx = wx => OX + FW / 2 + Math.round((wx - camX) * PPU);   // 월드 x → 캔버스 x
    const sy = wy => OY + REF_H / 2 - Math.round((wy - camY) * PPU); // 월드 y → 캔버스 y
    const sprite = (name, wx, wy, pxv, pyv) => {
      const im = IMG[name];
      ctx.drawImage(im, sx(wx) - Math.round(im.width * pxv), sy(wy) - (im.height - Math.round(im.height * pyv)));
    };
    const tiledX = (im, left, top, w) => { for (let x = 0; x < w; x += im.width) ctx.drawImage(im, 0, 0, Math.min(im.width, w - x), im.height, left + x, top, Math.min(im.width, w - x), im.height); };

    ctx.save();
    ctx.beginPath(); ctx.rect(OX, OY, FW, REF_H); ctx.clip();
    ctx.fillStyle = SKY; ctx.fillRect(OX, OY, FW, REF_H);

    for (const c of this.clouds) sprite('cloud', c.x, c.y, 0.5, 0.5);
    const back = IMG.background;
    tiledX(back, sx(this.backX), sy(FLOOR_Y) - back.height, (VIEW_W + 16) * PPU);
    if (this.nestVisible) {
      const dot = 1 / PPU;
      const nestBottom = FLOOR_Y + roundEven(START_Y * PPU) * dot - 13 * dot;
      sprite('tree', this.nestX, nestBottom + 4 * dot - 128 * dot, 0.5, 0);
      this._nestBottom = nestBottom;
    }
    // 기둥
    const right = VIEW_W / 2 + PIPE_W + Math.abs(camX), leftE = -VIEW_W / 2 - PIPE_W - Math.abs(camX);
    for (const w of this.waves) {
      const x = w.xAt(this.t);
      if (x > right || x < leftE) continue;
      const left = sx(x) - 12;
      if (w.hasBottom) {
        const len = Math.round(w.bottomLen * PPU), body = Math.max(0, len - 12), floor = sy(FLOOR_Y);
        for (let y = 0; y < body; y += 16) { const h = Math.min(16, body - y); ctx.drawImage(IMG.pipe_body, 0, 16 - h, 24, h, left, floor - y - h, 24, h); }
        ctx.drawImage(IMG.pipe_cap, left - 2, floor - body - 12);
      }
      if (w.hasTop) {
        const len = Math.round(w.topLen * PPU), body = Math.max(0, len - 12), ceil = sy(FLOOR_Y + PLAY_H);
        for (let y = 0; y < body; y += 16) { const h = Math.min(16, body - y); ctx.drawImage(IMG.pipe_body_flip, 0, 0, 24, h, left, ceil + y, 24, h); }
        ctx.drawImage(IMG.pipe_cap_flip, left - 2, ceil + body);
      }
    }
    // 바닥
    tiledX(IMG.ground, sx(this.groundX), sy(-VIEW_H / 2) - 32, (VIEW_W + 4) * PPU);
    // 새
    sprite(this.birdSprite, BIRD_X, FLOOR_Y + this.birdY, 0.5, 0.5);
    if (this.nestVisible) sprite('nest', this.nestX, this._nestBottom, 0.5, 0);
    ctx.restore();
  }
}

// ===================================================================== GameUI
const MODE_NAMES = ['자동', '세로', '가로', '분할'];
const MODE_CAPTIONS = ['화면 비율에 맞춤', '세로 전체 화면', '가로 전체 화면', '세로 게임 + 옆 설정'];
const PANEL_W = 148, PANEL_H = 262, CONTENT = 124, CL = -CONTENT / 2, CR = CONTENT / 2;
const CONFETTI_COLORS = ['#F8D030', '#F08030', '#73BF2E', '#A8E05A', '#FFFFFF', '#FFE98A'];

class GameUI {
  constructor(ev) { this.ev = ev; this.popTime = -1; this.pendingBlink = 0; this.pendingOn = false; }

  get narrow() { return this.layout !== 'Landscape'; }

  build(layout) {
    this.layout = layout;
    this.frameW = this.narrow ? PORT_W : REF_W;
    this.root = node(null, { w: 4000, h: 4000 });
    this.frame = UI.rect(this.root, 0, 0, this.frameW, REF_H);
    this.modeButtons = []; this.tuningSliders = []; this.tuningValues = []; this.rankRows = []; this.rankMedals = [];
    this.tabBasic = this.tabFlight = null;
    this.buildTitle(); this.buildLobby(); this.buildLoading(); this.buildPlaying();
    this.buildResult(); this.buildRanking(); this.buildPause(); this.buildSettings();
    this.fx = UI.rect(this.frame, 0, 0, this.frameW, REF_H);
    this.flash = UI.solid(this.fx, '#FFFFFF', 0, 0, this.frameW, REF_H);
    this.flash.visible = false;
    this.sparks = []; this.confetti = [];
    this.hideAll();
  }

  buildPause() {
    const pz = this.pause = UI.rect(this.frame, 0, 0, this.frameW, REF_H);
    UI.blocker(pz);
    const p = UI.panel(pz, 0, 0, this.narrow ? 128 : 144, 112);
    UI.text(p, '일시정지', 0, 36, 100, true);
    UI.button(p, '계속하기', 0, 6, 80, 24, () => this.ev.pauseResumed());
    UI.button(p, '로비로', 0, -26, 80, 24, () => this.ev.pauseQuit());
    UI.text(p, 'ESC: 계속', 0, -48, 100, true);
    pz.visible = false;
  }
  showPause(on) { show(this.pause, on); if (this.pauseButton) show(this.pauseButton, !on); }
  isOverPause(p) { const b = this.pauseButton; return b && b.visible && this.playing.visible && b._l !== undefined && inside(b, p); }

  buildTitle() {
    this.title = UI.rect(this.frame, 0, 0, this.frameW, REF_H);
    UI.image(this.title, 'title_logo', 0, 56, 144, 48);
    this.titleStart = UI.button(this.title, '게임 시작', 0, -56, 96, 24, () => this.ev.startGame());
  }

  buildLobby() {
    const lb = this.lobby = UI.rect(this.frame, 0, 0, this.frameW, REF_H);
    UI.text(lb, '준비됐나요?', 0, 96, 100);
    if (this.narrow) {
      this.stats(lb, 0, -62, 136);
      this.lobbyStart = UI.button(lb, '시작하기', 0, -100, 112, 24, () => this.ev.startRun());
      this.lobbyRanking = UI.iconButton(lb, 'icon_trophy', -62, 118, () => this.ev.rankingPressed());
      this.lobbySettings = UI.iconButton(lb, 'icon_settings', 62, 118, () => this.ev.settingsPressed());
    } else {
      this.stats(lb, 0, -26, 176);
      this.lobbyStart = UI.button(lb, '시작하기', 0, -64, 112, 24, () => this.ev.startRun());
      this.lobbyRanking = UI.iconButton(lb, 'icon_trophy', -220, 112, () => this.ev.rankingPressed());
      this.lobbySettings = UI.iconButton(lb, 'icon_settings', 220, 112, () => this.ev.settingsPressed());
    }
    show(this.lobbySettings, this.layout !== 'Split');
  }

  stats(parent, x, y, w) {
    const p = UI.rect(parent, x, y, w, 52);
    const col = (cx, label, unit) => {
      const c = UI.rect(p, cx, 0, w / 2, 52);
      UI.text(c, label, 0, 12, w / 2 - 4);
      return { number: UI.number(c, 0, -8, 96, 0), unit: UI.text(c, unit, 0, 0, 32, false, 0) };
    };
    this.best = col(-w / 4, '최고 점수', '점');
    this.plays = col(w / 4, '플레이 타임', '회');
  }

  static centerValue(col, value) {
    const gap = 2, nw = numWidth(value), uw = measure(col.unit.font, col.unit.text);
    const left = Math.trunc(-(nw + gap + uw) / 2);
    col.number.x = left + col.number.w / 2;
    col.unit.x = left + nw + gap + col.unit.w / 2;
    col.unit.y = col.number.y - 3;
    col.number.value = value;
  }

  buildLoading() {
    const ld = this.loading = UI.rect(this.frame, 0, 0, this.frameW, REF_H);
    this.loadingW = this.narrow ? 128 : 160;
    UI.text(ld, '준비 중...', 0, 12);
    UI.image(ld, 'ui_slider_bg', 0, -12, this.loadingW, 8, true);
    this.loadingFill = UI.image(ld, 'ui_slider_fill', -this.loadingW / 2, -12, 8, 8, true);
    this.loadingFill.px = 0;
  }

  buildPlaying() {
    const pl = this.playing = UI.rect(this.frame, 0, 0, this.frameW, REF_H);
    this.scoreNumber = UI.number(pl, 0, 108);
    this.hint = UI.rect(pl, 0, -24, this.frameW, 32);
    UI.text(this.hint, '눌러서 출발', 0, 8, this.frameW);
    UI.text(this.hint, '길게 누르면 더 높이', 0, -8, this.frameW);
    this.recordPop = UI.text(pl, '신기록!', 0, 84, this.frameW);
    this.recordPop.visible = false;
    this.pauseButton = UI.iconButton(pl, 'icon_pause', this.narrow ? 62 : 220, this.narrow ? 118 : 112, () => this.ev.pausePressed());
  }

  buildResult() {
    const rs = this.result = UI.rect(this.frame, 0, 0, this.frameW, REF_H);
    this.confettiLayer = UI.rect(rs, 0, 0, this.frameW, REF_H);   // 패널 뒤에서 흩날림
    const w = this.narrow ? PANEL_W : 200, tw = w - 12;
    const rp = UI.panel(rs, 0, 0, w, 136);
    this.newRecord = UI.text(rs, '신기록!', 0, 84);
    UI.text(rp, '이번 점수', 0, 46, tw, true);
    this.resultNumber = UI.number(rp, 0, 22);
    this.resultBest = UI.text(rp, '', 0, -2, tw, true);
    this.resultRank = UI.text(rp, '', 0, -20, tw, true);
    this.resultRetry = UI.button(rp, '다시하기', -32, -46, 60, 24, () => this.ev.retry());
    this.resultLobby = UI.button(rp, '로비로', 32, -46, 60, 24, () => this.ev.resultClosed());
  }

  buildRanking() {
    const rk = this.ranking = UI.rect(this.frame, 0, 0, this.frameW, REF_H);
    UI.blocker(rk);
    this.rankW = this.narrow ? PANEL_W : 160;
    const half = this.rankW / 2 - 8;
    const p = this.rankPanel = UI.panel(rk, 0, 0, this.rankW, 100);
    this.rankTitle = UI.text(p, '랭킹', 0, 0, 100, true);
    const medals = ['icon_medal_gold', 'icon_medal_silver', 'icon_medal_bronze'];
    for (let i = 0; i < RANK_SIZE; i++) {
      if (i < medals.length) this.rankMedals.push(UI.image(p, medals[i], -half + 4, 0, 8, 8));
      this.rankRows.push([
        UI.text(p, '', -half + 11 + 14, 0, 28, true, 0),
        UI.text(p, '', -4, 0, 48, true, 1),
        UI.text(p, '', half - 20, 0, 40, true, 1),
      ]);
    }
    this.rankEmpty = UI.text(p, '아직 기록이 없습니다', 0, 0, this.rankW - 12, true);
    this.rankClose = UI.button(p, '닫기', 0, 0, 56, 24, () => this.ev.rankingClosed());
  }

  buildSettings() {
    const fw = this.frameW;
    if (this.layout === 'Split') {
      const st = this.settings = UI.rect(this.root, 0, 0, fw, REF_H);
      const x = PORT_W / 2 + 4 + PANEL_W / 2;
      const lp = UI.rect(st, -x, 0, PANEL_W, PANEL_H), rp = UI.rect(st, x, 0, PANEL_W, PANEL_H);
      this.panelText = false;
      this.header(lp, '설정'); this.basicContent(lp);
      this.header(rp, '비행 감각'); this.flightContent(rp);
      this.panelText = true;
      return;
    }
    this.panelText = true;
    const st = this.settings = UI.rect(this.frame, 0, 0, fw, REF_H);
    UI.blocker(st);
    if (this.layout === 'Landscape') {
      const colX = PANEL_W / 2 + 1, h = 222, dy = -20;
      const panel = UI.panel(st, 0, 0, colX * 2 + PANEL_W, h);
      const lp = UI.rect(panel, -colX, dy, PANEL_W, PANEL_H), rp = UI.rect(panel, colX, dy, PANEL_W, PANEL_H);
      UI.solid(panel, '#DED895', 0, 0, 1, h - 24);
      this.header(lp, '설정'); this.basicContent(lp, false);
      this.header(rp, '비행 감각'); this.flightContent(rp);
      this.accountContent(rp, 88 - TUNING_PARAMS.length * 26 - 34);
      UI.button(rp, '닫기', CR - 18, 112, 36, 24, () => this.ev.settingsClosed());
    } else {
      const p = UI.panel(st, 0, 0, PANEL_W, PANEL_H);
      this.tabBasic = UI.button(p, '기본', CL + 18, 112, 36, 24, () => this.showTab(true));
      this.tabFlight = UI.button(p, '비행', CL + 58, 112, 36, 24, () => this.showTab(false));
      UI.button(p, '닫기', CR - 18, 112, 36, 24, () => this.ev.settingsClosed());
      this.basicPage = UI.rect(p, 0, 0, PANEL_W, PANEL_H);
      this.flightPage = UI.rect(p, 0, 0, PANEL_W, PANEL_H);
      this.basicContent(this.basicPage);
      this.flightContent(this.flightPage);
      this.showTab(true);
    }
  }

  showTab(basic) {
    show(this.basicPage, basic); show(this.flightPage, !basic);
    this.tabBasic.selected = basic; this.tabFlight.selected = !basic;
  }

  plain(t) { if (!this.panelText) t.font = F.white; return t; }
  lText(p, text, left, y, w) { return this.plain(UI.text(p, text, left + w / 2, y, w, this.panelText, 0)); }
  rText(p, text, right, y, w) { return this.plain(UI.text(p, text, right - w / 2, y, w, this.panelText, 1)); }
  subText(p, text, left, y, w) { const t = this.lText(p, text, left, y, w); if (!this.panelText) t.font = F.light; return t; }
  header(p, text) { this.subText(p, text, CL, 112, 96); }

  basicContent(p, account = true) {
    this.subText(p, '화면 모드', CL, 92, 80);
    for (let i = 0; i < MODE_NAMES.length; i++) {
      const b = UI.button(p, MODE_NAMES[i], i % 2 === 0 ? CL + 29 : CR - 29, i < 2 ? 72 : 44, 58, 24, () => this.ev.screenModeChanged(i));
      this.modeButtons.push(b);
    }
    this.modeCaption = this.lText(p, '', CL, 24, CONTENT);
    this.lText(p, '배경음', CL, 4, 60);
    this.bgmValue = this.rText(p, '', CR, 4, 48);
    this.bgmSlider = UI.slider(p, 0, -9, i => this.ev.bgmChanged(i));
    this.lText(p, '효과음', CL, -24, 60);
    this.sfxValue = this.rText(p, '', CR, -24, 48);
    this.sfxSlider = UI.slider(p, 0, -37, i => this.ev.sfxChanged(i));
    if (account) this.accountContent(p, -60);
  }

  accountContent(p, y) {
    this.subText(p, '계정', CL, y, 32);
    this.rText(p, '게스트로 플레이 중', CR, y, 96);
    UI.button(p, '로그인', CL + 28, y - 24, 56, 24, () => this.ev.loginPressed());
    this.loginStatus = this.lText(p, '', CL, y - 48, CONTENT);
  }

  flightContent(p) {
    TUNING_PARAMS.forEach((tp, i) => {
      const y = 88 - i * 26;
      this.lText(p, tp.label, CL, y, 72);
      this.tuningValues.push(this.rText(p, '', CR, y, 52));
      this.tuningSliders.push(UI.slider(p, 0, y - 13, v => this.ev.tuningChanged(i, v)));
    });
    const ry = 88 - TUNING_PARAMS.length * 26 - 8;
    UI.button(p, '기본값', CL + 26, ry, 52, 24, () => this.ev.resetPressed());
    this.pendingNote = this.rText(p, '다음 판 적용', CR, ry, 64);
  }

  // ---------------- 매 프레임 ----------------
  lateUpdate(dt) {
    if (this.pendingNote) {
      this.pendingBlink += dt;
      this.pendingNote.visible = !this.pendingOn || this.pendingBlink % 0.8 < 0.5;
    }
    this.animateRecord(dt);
  }

  showDeath(pos) {
    this.sparks = [];
    if (this.pauseButton) show(this.pauseButton, false);
    this.flashTime = 0;
    this.flash.visible = true;
    for (let i = 0; i < 12; i++) {
      const a = i / 12 * Math.PI * 2 + (Math.random() * 0.4 - 0.2);
      const speed = 70 + Math.random() * 60;
      const col = i % 3 === 0 ? '#FFFFFF' : i % 3 === 1 ? '#F8D030' : '#F08030';
      this.sparks.push({ color: col, p: { x: pos.x, y: pos.y }, v: { x: Math.cos(a) * speed, y: Math.sin(a) * speed } });
    }
    this.sparkTime = 0;
  }

  animateDeath(dt) {
    if (this.flash.visible && (this.flashTime += dt) > 0.06) this.flash.visible = false;
    if (!this.sparks.length) return;
    this.sparkTime += dt;
    if (this.sparkTime > 0.45) { this.sparks = []; return; }
    for (const s of this.sparks) {
      s.v.x *= 1 - 4 * dt; s.v.y *= 1 - 4 * dt;
      s.p.x += s.v.x * dt; s.p.y += s.v.y * dt;
    }
  }

  animateRecord(dt) {
    if (this.popTime >= 0) {
      this.popTime += dt;
      const up = this.popTime < 0.4 ? Math.sin(this.popTime / 0.4 * Math.PI) * 6 : 0;
      this.recordPop.y = 84 + Math.round(up);
      if (this.popTime > 1.6) { this.popTime = -1; this.recordPop.visible = false; }
    }
    this.animateDeath(dt);
    if (!this.result.visible) return;
    this.resultTime += dt;
    let slide = clamp01(this.resultTime / 0.35);
    slide = 1 - (1 - slide) * (1 - slide) * (1 - slide);
    this.result.y = Math.round(REF_H * (1 - slide));
    if (!this.resultLobby.interactable && this.resultTime >= 0.6) this.resultLobby.interactable = this.resultRetry.interactable = true;
    if (!this.recordShowing) return;
    const bounce = Math.abs(Math.sin(this.resultTime * 5)) * 4;
    this.newRecord.y = 84 + Math.round(bounce);
    this.newRecord.visible = this.resultTime % 0.6 < 0.45 || this.resultTime > 2.4;
    if (this.resultTime < 2.5 && this.confetti.length < 60 && Math.random() < 0.6) this.spawnConfetti();
    const halfH = REF_H / 2;
    for (let i = this.confetti.length - 1; i >= 0; i--) {
      const c = this.confetti[i];
      c.v.y -= 120 * dt;
      c.v.x *= 1 - 1.5 * dt;
      c.p.x += c.v.x * dt; c.p.y += c.v.y * dt;
      if (c.p.y < -halfH - 4) this.confetti.splice(i, 1);
    }
  }

  spawnConfetti() {
    const half = this.frameW / 2, left = Math.random() < 0.5;
    this.confetti.push({
      color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
      p: { x: left ? -half + 8 : half - 8, y: -40 },
      v: { x: (left ? 1 : -1) * (20 + Math.random() * 70), y: 110 + Math.random() * 80 },
    });
  }

  showRecordPop() { this.popTime = 0; this.recordPop.visible = true; }

  hideAll() {
    for (const r of [this.title, this.lobby, this.loading, this.playing, this.result, this.ranking, this.pause]) r.visible = false;
    if (this.layout !== 'Split') this.settings.visible = false;
  }

  showTitle() { this.hideAll(); this.title.visible = true; this.titleStart.interactable = true; }
  lockTitle() { this.titleStart.interactable = false; }

  showLobby(d) {
    this.hideAll();
    this.lobby.visible = true;
    this.lobbyStart.interactable = this.lobbySettings.interactable = this.lobbyRanking.interactable = true;
    GameUI.centerValue(this.best, d.bestScore);
    GameUI.centerValue(this.plays, d.playCount);
  }
  lockLobby() { this.lobbyStart.interactable = this.lobbySettings.interactable = this.lobbyRanking.interactable = false; }

  showSettings(open) {
    if (this.layout === 'Split') return;
    this.settings.visible = open;
    if (open) { this.loginStatus.text = ''; if (this.tabBasic) this.showTab(true); }
  }
  get settingsOpen() { return this.layout !== 'Split' && this.settings.visible; }

  showSettingsValues(d, autoResolved) {
    this.modeButtons.forEach((b, i) => { b.selected = i === d.screenMode; });
    this.modeCaption.text = d.screenMode === 0 ? '자동: 지금은 ' + (autoResolved === 'Portrait' ? '세로' : '가로') : MODE_CAPTIONS[d.screenMode];
    sliderSet(this.bgmSlider, Math.round(d.bgmVolume * 10));
    sliderSet(this.sfxSlider, Math.round(d.sfxVolume * 10));
    this.bgmValue.text = Math.round(d.bgmVolume * 100) + '%';
    this.sfxValue.text = Math.round(d.sfxVolume * 100) + '%';
    TUNING_PARAMS.forEach((tp, i) => {
      sliderSet(this.tuningSliders[i], paramIndex(tp, d.tuning));
      this.tuningValues[i].text = paramText(tp, d.tuning);
    });
  }

  setPending(p) { if (p !== this.pendingOn) this.pendingBlink = 0; this.pendingOn = p; }
  showLoginUnavailable() { this.loginStatus.text = '아직 연결되지 않았습니다'; }

  showRanking(open, d) {
    this.ranking.visible = open;
    if (!open) return;
    const n = Math.min(d.ranking.length, this.rankRows.length), rows = Math.max(n, 1);
    const h = 28 + rows * 16 + 44, top = h / 2;
    this.rankPanel.h = h;
    this.rankPanel.y = this.narrow ? Math.min(16, 128 - top) : 0;
    this.rankTitle.y = top - 16;
    for (let i = 0; i < this.rankRows.length; i++) {
      const has = i < n, y = top - 38 - i * 16;
      for (const t of this.rankRows[i]) { t.visible = has; t.y = y; }
      if (i < this.rankMedals.length) { this.rankMedals[i].visible = has; this.rankMedals[i].y = y; }
      if (!has) continue;
      const date = d.ranking[i].date || '';
      this.rankRows[i][0].text = (i + 1) + '위';
      this.rankRows[i][1].text = d.ranking[i].score + '점';
      this.rankRows[i][2].text = date.length >= 10 ? date.substring(5) : date;
    }
    this.rankEmpty.visible = n === 0;
    this.rankEmpty.y = top - 38;
    this.rankClose.y = -top + 20;
  }

  showLoading(progress) {
    if (!this.loading.visible) { this.hideAll(); this.loading.visible = true; }
    this.loadingFill.w = Math.max(8, Math.round(this.loadingW * clamp01(progress)));
  }

  showPlaying(score, showHint) {
    this.hideAll();
    this.playing.visible = true;
    this.hint.visible = showHint;
    this.scoreNumber.value = score;
  }
  setScore(s) { this.scoreNumber.value = s; }
  hideHint() { this.hint.visible = false; }

  showResult(score, d, record, rank) {
    this.hideAll();
    const fresh = !this.result.visible;
    this.result.visible = true;
    if (fresh) {
      this.resultTime = 0;
      this.result.y = REF_H;
      this.resultLobby.interactable = this.resultRetry.interactable = false;
      this.confetti = [];
    }
    this.recordShowing = record;
    this.newRecord.visible = record;
    this.resultNumber.value = score;
    this.resultBest.text = '최고 점수 ' + d.bestScore + '점';
    this.resultRank.visible = rank > 0;
    this.resultBest.y = rank > 0 ? -2 : -11;
    this.resultRank.text = rank > 0 ? '랭킹 ' + rank + '위' : '';
  }

  draw() {
    drawNode(this.root, 0, 0);
    // 꽃가루(결과 패널 뒤)·불꽃은 2×2 도트
    const dot = (c, ox, oy) => { ctx.fillStyle = c.color; ctx.fillRect(ux(Math.round(c.p.x) + ox - 1), uy(Math.round(c.p.y) + oy + 1), 2, 2); };
    for (const s of this.sparks) dot(s, 0, 0);
  }
  drawConfetti() { if (this.result.visible) for (const c of this.confetti) { ctx.fillStyle = c.color; ctx.fillRect(ux(Math.round(c.p.x) - 1), uy(Math.round(c.p.y) + this.result.y + 1), 2, 2); } }
}

// ===================================================================== GameFlow
class Game {
  constructor() {
    this.save = new SaveService();
    this.audio = new AudioService(this.save.data.bgmVolume, this.save.data.sfxVolume);
    this.state = 'Title';
    this.score = 0; this.waves = []; this.simTime = 0; this.accumulator = 0; this.stateTime = 0; this.scroll = 0;
    this.saveRetry = 0; this.time = 0;
    this.commitSettings();
    this.world = new World();
    this.ui = new GameUI({
      startGame: () => this.onStartGame(),
      startRun: () => this.onStartRun(),
      settingsPressed: () => { if (this.state === 'Lobby' && !this.transitioning) { this.ui.showRanking(false, this.save.data); this.ui.showSettings(true); } },
      settingsClosed: () => this.ui.showSettings(false),
      rankingPressed: () => { if (this.state === 'Lobby' && !this.transitioning) { this.ui.showSettings(false); this.ui.showRanking(true, this.save.data); } },
      rankingClosed: () => this.ui.showRanking(false, this.save.data),
      loginPressed: () => this.ui.showLoginUnavailable(),
      screenModeChanged: m => { this.save.data.screenMode = m; this.settingChanged(); },
      bgmChanged: i => { this.save.data.bgmVolume = i / 10; this.settingChanged(); },
      sfxChanged: i => { this.save.data.sfxVolume = i / 10; this.settingChanged(); },
      tuningChanged: (p, i) => { const tp = TUNING_PARAMS[p]; this.save.data.tuning[tp.key] = paramValue(tp, i); this.settingChanged(); },
      resetPressed: () => { Object.assign(this.save.data.tuning, TUNING_DEFAULTS); this.settingChanged(); },
      resultClosed: () => { if (this.state === 'Result' && !this.transitioning && this.stateTime >= 0.5) { this.transitioning = true; this.enter('Lobby'); } },
      retry: () => {
        if (this.state !== 'Result' || this.transitioning || this.stateTime < 0.5) return;
        this.transitioning = true;
        if (this.resolve(this.activeMode) !== this.layout) { this.enter('Lobby'); return; }
        this.world.clearPipes();
        this.commitSettings();
        this.enter('Loading');
      },
      pausePressed: () => { if (this.state === 'Playing' && !this.paused && !this.isDead) this.setPaused(true); },
      pauseResumed: () => { if (this.paused) this.setPaused(false); },
      pauseQuit: () => { if (this.state === 'Playing' && this.paused) { this.setPaused(false); this.enter('Lobby'); } },
    });
    input.blocked = p => this.ui.isOverPause(p);
    this.applyLayout(this.resolve(this.activeMode));
    this.enter('Title');
  }

  // ---------------- 화면 배치 ----------------
  static get portraitScreen() { return innerHeight > innerWidth; }
  resolve(mode) {
    switch (mode) {
      case 1: return 'Portrait';
      case 2: return 'Landscape';
      case 3: return Game.portraitScreen ? 'Portrait' : 'Split';
      default: return Game.portraitScreen ? 'Portrait' : 'Landscape';
    }
  }
  get camX() { return this.layout === 'Landscape' ? 0 : PORT_CAM_X; }

  applyLayout(l) {
    const settingsOpen = this.ui.root && this.ui.settingsOpen;
    this.layout = l;
    FW = l === 'Landscape' ? REF_W : PORT_W;
    resize();
    this.ui.build(l);
    this.ui.showSettingsValues(this.save.data, this.resolve(0));
    this.refreshScreen();
    if (settingsOpen && this.state === 'Lobby') this.ui.showSettings(true);
  }

  refreshScreen() {
    const ui = this.ui;
    switch (this.state) {
      case 'Title': ui.showTitle(); break;
      case 'Lobby': ui.showLobby(this.save.data); break;
      case 'Loading': ui.showLoading(this.stateTime / LOADING_MIN); break;
      case 'Playing': ui.showPlaying(this.score, this.hintVisible); ui.showPause(this.paused); break;
      case 'Result':
        if (this.resultShown) ui.showResult(this.score, this.save.data, this.lastRecord, this.lastRank);
        else ui.showPlaying(this.score, false);
        break;
    }
    ui.setPending(this.inRound && this.hasPending);
  }

  // ---------------- 설정 ----------------
  get inRound() { return this.state === 'Loading' || this.state === 'Playing' || this.state === 'Result'; }
  get hasPending() {
    const d = this.save.data;
    return !tuningSame(this.active, d.tuning) || this.activeMode !== d.screenMode || !approx(this.activeBgm, d.bgmVolume) || !approx(this.activeSfx, d.sfxVolume);
  }
  settingChanged() {
    this.save.save();
    this.ui.showSettingsValues(this.save.data, this.resolve(0));
    if (this.inRound) { this.ui.setPending(this.hasPending); return; }
    this.commitSettings();
  }
  commitSettings() {
    const d = this.save.data;
    this.active = Object.assign({}, d.tuning);
    this.activeBgm = d.bgmVolume; this.activeSfx = d.sfxVolume; this.activeMode = d.screenMode;
    this.audio.setBgm(this.activeBgm); this.audio.setSfx(this.activeSfx);
    if (this.ui) this.ui.setPending(false);
  }

  // ---------------- 상태 전환 ----------------
  enter(s) {
    this.state = s; this.stateTime = 0; this.transitioning = false;
    switch (s) {
      case 'Title':
        this.ui.showTitle();
        this.audio.play('Lobby');
        break;
      case 'Lobby':
        this.world.clearPipes();
        this.world.setNest(0, false);
        this.audio.play('Lobby');
        this.commitSettings();
        if (this.resolve(this.activeMode) !== this.layout) this.applyLayout(this.resolve(this.activeMode));
        else this.ui.showLobby(this.save.data);
        break;
      case 'Loading':
        this.ready = false;
        this.world.setNest(0, true);
        this.ui.showLoading(0);
        this.seed = (Date.now() ^ (Math.random() * 0x7fffffff)) & 0x7fffffff;
        this.generator = new WaveGenerator(this.seed, this.active);
        this.waves = [];
        break;
      case 'Playing':
        this.score = 0;
        this.runId = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random())).replace(/-/g, '');
        this.save.beginRun();
        this.simTime = this.accumulator = 0;
        this.motor = motorStart(START_Y);
        this.isDead = false;
        this.hintVisible = true;
        this.launched = this.launchPress = this.recordPopped = this.paused = false;
        this.bestAtStart = this.save.data.bestScore;
        this.scrollBase = this.scroll;
        input.clear();
        this.world.clearPipes();
        this.world.setNest(0, true);
        this.ui.showPlaying(0, true);
        this.ui.showPause(false);
        break;
    }
  }

  onStartGame() {
    if (this.state !== 'Title' || this.transitioning) return;
    this.transitioning = true;
    this.ui.lockTitle();
    this.enter('Lobby');
  }
  onStartRun() {
    if (this.state !== 'Lobby' || this.transitioning) return;
    this.transitioning = true;
    this.ui.lockLobby();
    this.ui.showSettings(false);
    this.ui.showRanking(false, this.save.data);
    this.enter('Loading');
  }

  // ---------------- 갱신 ----------------
  update(dt) {
    this.time += dt;
    this.stateTime += dt;
    if (this.save.pending && (this.saveRetry += dt) > 1) { this.saveRetry = 0; this.save.save(); }

    const want = this.resolve(this.activeMode);
    if (want !== this.layout) this.applyLayout(want);
    input.gameRect = { l: -FW / 2, b: -REF_H / 2, w: FW, h: REF_H };
    this.shake = { x: 0, y: 0 };

    switch (this.state) {
      case 'Title':
      case 'Lobby':
        this.ambient(dt);
        break;
      case 'Loading':
        // 기둥 미리 만들기 (프레임마다 하나씩, 이 판의 수치로 경로 검증까지)
        if (!this.ready) { this.waves.push(this.generator.next()); if (this.waves.length >= PREPARED_WAVES) this.ready = true; }
        this.world.setBird(START_Y, true, dt, 0);
        this.ui.showLoading(this.stateTime / LOADING_MIN);
        if (this.ready && this.stateTime >= LOADING_MIN) this.enter('Playing');
        break;
      case 'Playing': {
        if (input.escPressedFrame) this.setPaused(!this.paused);
        if (this.paused) break;
        input.poll();
        if (!this.launched) {
          this.world.setBird(START_Y, true, dt, 0);
          if (!input.consumePress()) break;
          this.launched = this.launchPress = true;
          this.accumulator = 0;
          this.hintVisible = false;
          this.ui.hideHint();
          this.audio.launch();
          this.audio.play('Game');
        }
        this.accumulator += Math.min(dt, 0.25);
        while (this.accumulator >= DT && !this.isDead) { this.accumulator -= DT; this.tick(); }
        if (this.state !== 'Playing') break;
        const travelled = this.simTime * this.active.vForward;
        this.scroll = this.scrollBase + travelled;
        this.world.setScroll(this.scroll);
        this.world.setNest(travelled, travelled < VIEW_W);
        this.world.syncPipes(this.waves, this.simTime);
        this.world.setBird(this.motor.y, !this.isDead, dt, this.motor.vy > 0 ? 14 : 8);
        break;
      }
      case 'Result':
        this.deathUpdate(dt);
        break;
    }
  }

  ambient(dt) {
    this.scroll += this.active.vForward * 0.5 * dt;
    this.world.setScroll(this.scroll);
    const bob = Math.sin(this.time * 3) * 0.25;
    this.world.setBird(START_Y + bob, true, dt);
  }

  tick() {
    const pressed = input.consumePress() || this.launchPress;
    const launch = this.launchPress;
    this.launchPress = false;
    const prevY = this.motor.y;
    motorStep(this.motor, input.held, pressed, DT, this.active);
    this.simTime += DT;
    if (pressed && !launch) this.audio.jump();

    const waves = this.waves;
    while (waves.length === 0 || waves[waves.length - 1].xAt(this.simTime) < VIEW_W / 2 + waveSpacing(this.active))
      waves.push(this.generator.next());

    const midY = (prevY + this.motor.y) / 2, midT = this.simTime - DT / 2;
    let hit = this.motor.y - BIRD_HH <= 0;
    for (let i = 0; i < waves.length && !hit; i++)
      hit = waves[i].hits(this.motor.y, this.simTime) || waves[i].hits(midY, midT);
    if (hit) { this.die(); return; }

    for (const w of waves) {
      if (w.scored || this.simTime < w.passTime) continue;
      w.scored = true;
      this.score++;
      this.ui.setScore(this.score);
      if (!this.recordPopped && this.bestAtStart > 0 && this.score > this.bestAtStart) {
        this.recordPopped = true;
        this.ui.showRecordPop();
        this.audio.record();
      } else this.audio.score();
    }
    if (waves.length > 0 && waves[0].scored && waves[0].xAt(this.simTime) < -VIEW_W) waves.shift();
  }

  die() {
    if (this.isDead) return;
    this.isDead = true;
    if (this.motor.y < BIRD_HH) this.motor.y = BIRD_HH;
    this.audio.play('None');
    this.audio.hit();
    this.world.setBird(this.motor.y, false, 0);
    const r = this.save.completeRun(this.runId, this.score);
    this.lastRecord = r.record; this.lastRank = r.rank;
    this.enter('Result');
    this.deadY = this.motor.y;
    this.deadVy = 0;
    this.resultShown = false;
    this.recordSoundDone = false;
    this.ui.showDeath(this.birdOnFrame());
  }

  setPaused(p) {
    this.paused = p;
    this.ui.showPause(p);
    this.audio.pause(p);
    if (!p) { input.clear(); this.accumulator = 0; }
  }

  birdOnFrame() {
    return { x: roundEven((BIRD_X - this.camX) * PPU), y: roundEven((FLOOR_Y + this.deadY) * PPU) };
  }

  deathUpdate(dt) {
    if (this.deadY > BIRD_HH) {
      this.deadVy = Math.max(this.deadVy - this.active.gFall * dt, -this.active.fallMax);
      this.deadY = Math.max(BIRD_HH, this.deadY + this.deadVy * dt);
      this.world.setBird(this.deadY, false, 0);
    }
    const dot = 1 / PPU;
    if (this.stateTime < 0.25) {
      const f = Math.floor(this.stateTime * 30) % 4;
      this.shake = f === 0 ? { x: dot, y: 0 } : f === 1 ? { x: 0, y: -dot } : f === 2 ? { x: -dot, y: 0 } : { x: 0, y: dot };
    }
    // 사망 0.5초 뒤 결과창 (위에서 내려옴), 신기록이면 0.4초 뒤 팡파르
    if (!this.resultShown && this.stateTime >= 0.5) {
      this.resultShown = true;
      this.ui.showResult(this.score, this.save.data, this.lastRecord, this.lastRank);
      this.ui.setPending(this.hasPending);
    }
    if (this.lastRecord && this.resultShown && !this.recordSoundDone && this.stateTime >= 0.9) {
      this.recordSoundDone = true;
      this.audio.record();
    }
  }

  draw() {
    ctx.fillStyle = BACKDROP;
    ctx.fillRect(0, 0, CW, CH);
    const sh = this.shake || { x: 0, y: 0 };
    this.world.draw(this.camX + sh.x, sh.y);
    this.ui.drawConfetti();
    this.ui.draw();
  }
}

// ===================================================================== 입력 연결 + 메인 루프
let game = null;
let capture = null;   // 누른 버튼/슬라이더

function toUi(e) {
  const r = canvas.getBoundingClientRect();
  const cx = (e.clientX - r.left) * CW / r.width, cy = (e.clientY - r.top) * CH / r.height;
  return { x: cx - OX - FW / 2, y: OY + REF_H / 2 - cy };
}

function sliderTrack(s, p) {
  const lx = p.x - s._cx;
  const i = clamp(roundEven((lx + 61 - 6) / 11), 0, 10);
  if (i === s.index) return;
  sliderSet(s, i);
  game.audio.click();
  s.onChange(i);
}

canvas.addEventListener('pointerdown', e => {
  e.preventDefault();
  if (!game) return;
  game.audio.unlock();
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  const p = toUi(e);
  input.pointerDown = true;
  input.pointerPressedFrame = p;
  const h = hitTest(game.ui.root, p);
  if (h && h.button && h.interactable) { capture = h; h.pressing = true; h.hover = true; }
  else if (h && h.slider) { capture = h; sliderTrack(h, p); }
  else capture = null;
});
canvas.addEventListener('pointermove', e => {
  if (!capture) return;
  const p = toUi(e);
  if (capture.button) capture.hover = inside(capture, p);
  else if (capture.slider) sliderTrack(capture, p);
});
function pointerUp(e) {
  input.pointerDown = false;
  if (!capture) return;
  const c = capture;
  capture = null;
  if (c.button) {
    const over = inside(c, toUi(e));
    c.pressing = c.hover = false;
    if (over && c.interactable && c.visible) { game.audio.click(); c.onClick(); }
  }
}
canvas.addEventListener('pointerup', pointerUp);
canvas.addEventListener('pointercancel', e => { input.pointerDown = false; if (capture) { capture.pressing = false; capture = null; } });
canvas.addEventListener('contextmenu', e => e.preventDefault());

addEventListener('keydown', e => {
  if (!game) return;
  game.audio.unlock();
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) { input.spacePressedFrame = true; } input.spaceDown = true; }
  if (e.code === 'Escape' && !e.repeat) input.escPressedFrame = true;
});
addEventListener('keyup', e => { if (e.code === 'Space') input.spaceDown = false; });
addEventListener('blur', () => { input.spaceDown = false; input.pointerDown = false; });
addEventListener('resize', () => { if (game) resize(); });

let last = 0;
function frame(now) {
  const dt = last ? Math.min((now - last) / 1000, 0.25) : 0;
  last = now;
  game.update(dt);
  game.ui.lateUpdate(dt);
  input.endFrame();
  game.draw();
  requestAnimationFrame(frame);
}

loadAssets().then(() => {
  game = new Game();
  requestAnimationFrame(frame);
}).catch(err => {
  console.error(err);
  document.body.textContent = '게임을 불러오지 못했습니다: ' + err.message;
});
