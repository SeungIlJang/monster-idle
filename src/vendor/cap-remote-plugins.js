/* 원격 페이지용 Capacitor 플러그인 껍데기 — 앱이 원래 넣어 주는 것(JSExport.getPluginJS)을 그대로 흉내 낸다.
 *
 * 왜 필요한가: 앱의 OTA 로더는 https://seungiljang.github.io/games/monsteridle/ 로 **이동**한다(import.meta.url 이
 * 원격 기준이어야 그림 경로가 맞는다). 그런데 Capacitor 6 은 브리지 스크립트(window.Capacitor · Plugins)를
 * **앱 출처(https://localhost)에만** 넣는다(Bridge.loadWebView 의 addDocumentStartJavaScript 가 앱 URL 하나만 허용).
 * 그래서 원격 페이지에선 Plugins.AdMob 이 없어 광고가 영영 시뮬레이션으로만 돌았다(2026-12-04 "광고 안 나와").
 *
 * 네이티브 쪽 통로(window.androidBridge)는 allowNavigation 출처에도 열려 있다(MessageHandler 가
 * getAllowedOriginRules — allowNavigation 포함 — 로 등록). 빠진 건 자바스크립트 쪽 껍데기뿐이라
 * index.html 이 앱 안에서만 native-bridge.js + 이 파일을 불러 채운다. 새 AAB 없이 OTA 로 고쳐진다.
 *
 * 앱에 실제로 들어 있는 플러그인만 적는다(android/app/src/main/assets/capacitor.plugins.json — 지금은 AdMob 하나).
 * 없는 플러그인을 적으면 부를 때 네이티브가 거절한다. 메서드 목록은 @capacitor-community/admob 6.x 의
 * AdMob.java @PluginMethod 전부이고, 모두 promise 형이다(기본값).
 */
(function (w) {
  var PLUGINS = {
    AdMob: ['initialize', 'requestTrackingAuthorization', 'trackingAuthorizationStatus', 'requestConsentInfo',
      'showConsentForm', 'resetConsentInfo', 'setApplicationMuted', 'setApplicationVolume', 'showBanner',
      'hideBanner', 'resumeBanner', 'removeBanner', 'prepareInterstitial', 'showInterstitial',
      'prepareRewardVideoAd', 'showRewardVideoAd', 'prepareRewardInterstitialAd', 'showRewardInterstitialAd'],
  };
  var a = (w.Capacitor = w.Capacitor || {});
  var p = (a.Plugins = a.Plugins || {});
  var headers = [];
  Object.keys(PLUGINS).forEach(function (id) {
    var t = (p[id] = {});
    t.addListener = function (eventName, callback) { return w.Capacitor.addListener(id, eventName, callback); };
    PLUGINS[id].forEach(function (m) {
      t[m] = function (options) { return w.Capacitor.nativePromise(id, m, options); };
    });
    headers.push({ name: id, methods: PLUGINS[id].map(function (m) { return { name: m, rtype: 'promise' }; }) });
  });
  w.Capacitor.PluginHeaders = headers;
})(window);
