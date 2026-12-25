// 自動ページ送りの純粋ロジック（React Native非依存、単体テスト対象）
const MIN_INTERVAL = 0.5;
const MAX_INTERVAL = 120;

function clampInterval(seconds) {
  if (!Number.isFinite(seconds)) return 20;
  return Math.min(MAX_INTERVAL, Math.max(MIN_INTERVAL, Math.round(seconds * 2) / 2));
}

// 状態機械: idle -> running <-> paused -> idle
function createState(intervalSeconds) {
  return { status: 'idle', interval: clampInterval(intervalSeconds), remaining: clampInterval(intervalSeconds) };
}
function start(state) {
  return { ...state, status: 'running', remaining: state.interval };
}
function stop(state) {
  return { ...state, status: 'idle', remaining: state.interval };
}
function pause(state) {
  return state.status === 'running' ? { ...state, status: 'paused' } : state;
}
function resume(state) {
  return state.status === 'paused' ? { ...state, status: 'running' } : state;
}
function setIntervalSeconds(state, seconds) {
  const interval = clampInterval(seconds);
  return { ...state, interval, remaining: Math.min(state.remaining, interval) };
}
// 0.5秒進める。戻り値 {state, shouldTurnPage}
function tick(state) {
  if (state.status !== 'running') return { state, shouldTurnPage: false };
  const remaining = state.remaining - 0.5;
  if (remaining <= 0) {
    return { state: { ...state, remaining: state.interval }, shouldTurnPage: true };
  }
  return { state: { ...state, remaining }, shouldTurnPage: false };
}
// アプリ状態変化: background/inactiveで一時停止、activeで復帰（自動再開はしない仕様も選べる）
function onAppStateChange(state, appState, autoResume = true) {
  if (appState === 'background' || appState === 'inactive') return pause(state);
  if (appState === 'active' && autoResume) return resume(state);
  return state;
}

module.exports = { MIN_INTERVAL, MAX_INTERVAL, clampInterval, createState, start, stop, pause, resume, setIntervalSeconds, tick, onAppStateChange };
