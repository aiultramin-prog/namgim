// 첫 그리기 전에 테마를 정해 깜빡임을 막는다(CSP를 위해 인라인 대신 파일로 둔다)
(function () {
  try {
    var t = localStorage.getItem('nmg.theme');
    var dark = t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  } catch (e) {}
})();